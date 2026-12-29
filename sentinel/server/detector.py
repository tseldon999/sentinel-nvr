"""Object detection with YOLO (v8 / 11) ONNX models.

Runs on an Intel GPU through OpenVINO when one is available (an iGPU passed into the LXC), which takes the
heaviest work off the CPU; otherwise on the CPU through onnxruntime. One shared model serves every camera.
Any Ultralytics-exported model works, including custom ones with a 'package' class.
"""
from __future__ import annotations

import ast
import logging
import os
import threading
import time

import cv2
import numpy as np

log = logging.getLogger("sentinel.detector")

COCO = ["person", "bicycle", "car", "motorcycle", "airplane", "bus", "train", "truck", "boat", "traffic light",
        "fire hydrant", "stop sign", "parking meter", "bench", "bird", "cat", "dog", "horse", "sheep", "cow",
        "elephant", "bear", "zebra", "giraffe", "backpack", "umbrella", "handbag", "tie", "suitcase", "frisbee",
        "skis", "snowboard", "sports ball", "kite", "baseball bat", "baseball glove", "skateboard", "surfboard",
        "tennis racket", "bottle", "wine glass", "cup", "fork", "knife", "spoon", "bowl", "banana", "apple",
        "sandwich", "orange", "broccoli", "carrot", "hot dog", "pizza", "donut", "cake", "chair", "couch",
        "potted plant", "bed", "dining table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard",
        "cell phone", "microwave", "oven", "toaster", "sink", "refrigerator", "book", "clock", "vase",
        "scissors", "teddy bear", "hair drier", "toothbrush"]


GPU_NODE = "/dev/dri/renderD128"
OV_CACHE = "/var/cache/sentinel/openvino"  # compiled GPU kernels, so a restart doesn't recompile for ~20 s


def _cpu_threads(threads: int) -> int:
    if threads:
        return threads
    try:
        n = len(os.sched_getaffinity(0))  # the LXC's cores, not the host's
    except (AttributeError, OSError):
        n = os.cpu_count() or 2
    return max(1, min(4, n // 2 or 1))  # leave the rest for ffmpeg and the web server


class _OpenVINO:
    """Inference on an Intel GPU. Each camera thread gets its own infer request (they aren't thread-safe)."""

    def __init__(self, model_path: str):
        import openvino as ov  # optional dependency, installed when the LXC has a GPU

        core = ov.Core()
        if "GPU" not in core.available_devices:
            raise RuntimeError(f"no Intel GPU visible to OpenVINO (devices: {core.available_devices})")
        try:
            os.makedirs(OV_CACHE, exist_ok=True)
            core.set_property({"CACHE_DIR": OV_CACHE})
        except Exception:  # noqa: BLE001 - the cache is only a speed-up
            pass
        self.model = core.compile_model(model_path, "GPU", {"PERFORMANCE_HINT": "LATENCY"})
        self.out = self.model.output(0)
        self.shape = list(self.model.input(0).shape)
        self.name = "GPU (OpenVINO, " + str(core.get_property("GPU", "FULL_DEVICE_NAME")).replace("(iGPU)", "").strip() + ")"
        self.local = threading.local()

    def run(self, blob: np.ndarray) -> np.ndarray:
        req = getattr(self.local, "req", None)
        if req is None:
            req = self.local.req = self.model.create_infer_request()
        return req.infer({0: blob})[self.out]


class YoloDetector:
    def __init__(self, model_path: str, input_size: int = 640, providers=None, threads: int = 0,
                 labels: list[str] | None = None, nms: float = 0.45, label_map: dict[str, str] | None = None,
                 device: str = "auto"):
        import onnxruntime as ort

        so = ort.SessionOptions()
        so.intra_op_num_threads = _cpu_threads(threads)
        # Don't let idle worker threads spin waiting for the next frame: between frames they'd burn CPU for nothing.
        so.add_session_config_entry("session.intra_op.allow_spinning", "0")
        so.add_session_config_entry("session.inter_op.allow_spinning", "0")
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        available = ort.get_available_providers()
        providers = [p for p in (providers or ["CPUExecutionProvider"]) if p in available] or ["CPUExecutionProvider"]
        self.session = ort.InferenceSession(model_path, sess_options=so, providers=providers)
        self.input_name = self.session.get_inputs()[0].name
        shape = self.session.get_inputs()[0].shape
        self.size = int(shape[2]) if isinstance(shape[2], int) else input_size
        self.nms = nms
        self.labels = labels or self._labels_from_metadata() or COCO
        self._path, self._so, self._providers = model_path, so, providers
        self._gpu_fails = 0
        self._gpu_lock = threading.Lock()
        self.gpu: _OpenVINO | None = None
        device = str(device or "auto").lower()
        if device in ("auto", "gpu") and (device == "gpu" or os.path.exists(GPU_NODE)):
            try:
                self.gpu = _OpenVINO(model_path)
                if isinstance(self.gpu.shape[2], int):
                    self.size = int(self.gpu.shape[2])
                self.run(np.zeros((1, 3, self.size, self.size), np.float32))  # compile/warm up now, not on the first visitor
                self.session = None  # the CPU copy isn't needed any more
            except Exception as e:  # noqa: BLE001
                self.gpu = None
                (log.warning if device == "gpu" else log.info)("%s: GPU not used, detecting on the CPU (%s)",
                                                               os.path.basename(model_path), e)
        if label_map:  # e.g. YOLO-World prompts "cardboard box", "parcel" ... all reported as "package"
            self.labels = [label_map.get(lbl, lbl) for lbl in self.labels]
        self._label_idx = np.array([sorted(set(self.labels)).index(lbl) for lbl in self.labels])
        self._label_names = sorted(set(self.labels))
        self.lock = threading.Lock()
        where = [self.gpu.name] if self.gpu else [f"CPU ({so.intra_op_num_threads} threads)"]
        self.stats = {"inference_ms": 0.0, "count": 0, "providers": where, "device": "gpu" if self.gpu else "cpu"}
        log.info("Loaded %s (%dpx, %d classes) on %s", model_path, self.size, len(self.labels), where[0])

    def run(self, blob: np.ndarray) -> np.ndarray:
        gpu = self.gpu
        if gpu:
            try:
                out = gpu.run(blob)
                self._gpu_fails = 0
                return out
            except Exception as e:  # noqa: BLE001
                self._gpu_trouble(gpu, e)
                raise
        return self.session.run(None, {self.input_name: blob})[0]

    def _gpu_trouble(self, gpu: "_OpenVINO", err: Exception) -> None:
        """The GPU stopped running the model (e.g. CL_OUT_OF_RESOURCES after a GPU reset, which OpenVINO never
        recovers from by itself): compile it again, and if that doesn't help, carry on on the CPU."""
        with self._gpu_lock:
            if self.gpu is not gpu:  # another camera thread already dealt with it
                return
            self._gpu_fails += 1
            name = os.path.basename(self._path)
            if self._gpu_fails == 3:
                try:
                    self.gpu = _OpenVINO(self._path)
                    log.warning("%s: the GPU stopped running the model (%s); compiled it again", name, str(err).splitlines()[-1][:160])
                except Exception as e:  # noqa: BLE001
                    log.warning("%s: couldn't compile the model on the GPU again (%s)", name, e)
                    self._gpu_fails = 6
            if self._gpu_fails >= 6:
                import onnxruntime as ort
                self.session = ort.InferenceSession(self._path, sess_options=self._so, providers=self._providers)
                self.gpu = None
                self.stats["providers"] = [f"CPU ({self._so.intra_op_num_threads} threads) — GPU failed, restart Sentinel to retry it"]
                self.stats["device"] = "cpu"
                log.error("%s: the GPU keeps failing (%s); detecting on the CPU until Sentinel restarts", name,
                          str(err).splitlines()[-1][:160])

    def _labels_from_metadata(self) -> list[str] | None:
        try:
            names = self.session.get_modelmeta().custom_metadata_map.get("names")
            if names:
                d = ast.literal_eval(names)
                return [d[i] for i in sorted(d)]
        except Exception:  # noqa: BLE001
            pass
        return None

    def detect(self, frame: np.ndarray, min_score: float = 0.4,
               wanted: set[str] | None = None) -> list[tuple[str, float, tuple[float, float, float, float]]]:
        """Returns [(label, score, (x1,y1,x2,y2) normalised 0..1)]"""
        h, w = frame.shape[:2]
        s = self.size
        scale = min(s / w, s / h)
        nw, nh = int(round(w * scale)), int(round(h * scale))
        px, py = (s - nw) // 2, (s - nh) // 2
        canvas = np.full((s, s, 3), 114, dtype=np.uint8)
        canvas[py:py + nh, px:px + nw] = cv2.resize(frame, (nw, nh), interpolation=cv2.INTER_LINEAR)
        blob = cv2.dnn.blobFromImage(canvas, 1 / 255.0, swapRB=True)

        t0 = time.perf_counter()
        out = self.run(blob)
        dt = (time.perf_counter() - t0) * 1000
        st = self.stats
        st["inference_ms"] = dt if st["count"] == 0 else st["inference_ms"] * 0.95 + dt * 0.05
        st["count"] += 1

        pred = out[0]
        if pred.shape[0] < pred.shape[1]:  # (4+nc, N) -> (N, 4+nc)
            pred = pred.T
        scores_all = pred[:, 4:]
        cls = scores_all.argmax(1)
        scores = scores_all[np.arange(len(cls)), cls]
        keep = scores >= min_score
        if wanted is not None:
            wanted_idx = np.array([i < len(self.labels) and self.labels[i] in wanted for i in range(scores_all.shape[1])])
            keep &= wanted_idx[cls]
        if not keep.any():
            return []
        boxes, scores, cls = pred[keep, :4], scores[keep], cls[keep]
        x1 = (boxes[:, 0] - boxes[:, 2] / 2 - px) / scale
        y1 = (boxes[:, 1] - boxes[:, 3] / 2 - py) / scale
        bw, bh = boxes[:, 2] / scale, boxes[:, 3] / scale
        results = []
        grp = self._label_idx[np.minimum(cls, len(self._label_idx) - 1)]  # NMS per reported label, not per prompt
        for c in np.unique(grp):
            m = np.where(grp == c)[0]
            rects = [[float(x1[i]), float(y1[i]), float(bw[i]), float(bh[i])] for i in m]
            idx = cv2.dnn.NMSBoxes(rects, [float(scores[i]) for i in m], min_score, self.nms)
            for j in np.array(idx).flatten():
                i = m[j]
                bx1, by1 = max(0.0, x1[i] / w), max(0.0, y1[i] / h)
                bx2, by2 = min(1.0, (x1[i] + bw[i]) / w), min(1.0, (y1[i] + bh[i]) / h)
                label = self._label_names[c]
                results.append((label, float(scores[i]), (float(bx1), float(by1), float(bx2), float(by2))))
        return results


class MotionDetector:
    """Cheap background-subtraction motion gate so YOLO only runs when something changes."""

    def __init__(self, width: int, height: int, threshold: float, mask_polys: list | None = None):
        self.w, self.h = max(64, width // 4), max(36, height // 4)
        self.threshold = threshold
        self.bg = None
        self.mask = None
        if mask_polys:
            self.mask = np.full((self.h, self.w), 255, dtype=np.uint8)
            for poly in mask_polys:
                pts = np.array([[x * self.w, y * self.h] for x, y in poly], dtype=np.int32)
                cv2.fillPoly(self.mask, [pts], 0)
        self.boxes: list[tuple[float, float, float, float]] = []

    def update(self, frame: np.ndarray) -> float:
        small = cv2.resize(frame, (self.w, self.h), interpolation=cv2.INTER_AREA)
        gray = cv2.GaussianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), (5, 5), 0).astype(np.float32)
        if self.bg is None:
            self.bg = gray
            return 0.0
        diff = cv2.absdiff(gray, self.bg)
        cv2.accumulateWeighted(gray, self.bg, 0.1)
        _, th = cv2.threshold(diff.astype(np.uint8), 25, 255, cv2.THRESH_BINARY)
        if self.mask is not None:
            th = cv2.bitwise_and(th, self.mask)
        th = cv2.dilate(th, None, iterations=2)
        ratio = float(np.count_nonzero(th)) / th.size
        self.boxes = []
        if ratio >= self.threshold:
            contours, _ = cv2.findContours(th, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for c in contours:
                x, y, cw, ch = cv2.boundingRect(c)
                if cw * ch > 20:
                    self.boxes.append((x / self.w, y / self.h, (x + cw) / self.w, (y + ch) / self.h))
        return ratio
