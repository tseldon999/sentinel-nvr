"""Object detection with YOLO (v8 / 11) ONNX models via onnxruntime.

One shared session serves every camera; onnxruntime's run() is thread-safe.
Any Ultralytics-exported model works, including custom ones with a 'package' class.
"""
from __future__ import annotations

import ast
import logging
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


class YoloDetector:
    def __init__(self, model_path: str, input_size: int = 640, providers=None, threads: int = 0,
                 labels: list[str] | None = None, nms: float = 0.45, label_map: dict[str, str] | None = None):
        import onnxruntime as ort

        so = ort.SessionOptions()
        if threads:
            so.intra_op_num_threads = threads
        so.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL
        available = ort.get_available_providers()
        providers = [p for p in (providers or ["CPUExecutionProvider"]) if p in available] or ["CPUExecutionProvider"]
        self.session = ort.InferenceSession(model_path, sess_options=so, providers=providers)
        self.input_name = self.session.get_inputs()[0].name
        shape = self.session.get_inputs()[0].shape
        self.size = int(shape[2]) if isinstance(shape[2], int) else input_size
        self.nms = nms
        self.labels = labels or self._labels_from_metadata() or COCO
        if label_map:  # e.g. YOLO-World prompts "cardboard box", "parcel" ... all reported as "package"
            self.labels = [label_map.get(lbl, lbl) for lbl in self.labels]
        self._label_idx = np.array([sorted(set(self.labels)).index(lbl) for lbl in self.labels])
        self._label_names = sorted(set(self.labels))
        self.lock = threading.Lock()
        self.stats = {"inference_ms": 0.0, "count": 0, "providers": self.session.get_providers()}
        log.info("Loaded %s (%dpx, %d classes) on %s", model_path, self.size, len(self.labels),
                 self.session.get_providers())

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
        out = self.session.run(None, {self.input_name: blob})[0]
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
