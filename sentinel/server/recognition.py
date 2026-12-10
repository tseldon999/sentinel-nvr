"""Face recognition (OpenCV YuNet + SFace) and licence plate reading (YOLO plate detector + fast-plate-ocr)."""
from __future__ import annotations

import difflib
import logging
import os
import shutil
import threading
import time

import cv2
import numpy as np

log = logging.getLogger("sentinel.recognition")


class FaceRecognizer:
    def __init__(self, cfg: dict, library_dir: str):
        self.cfg = cfg
        self.dir = library_dir
        self.unknown_dir = os.path.join(library_dir, "_unknown")
        os.makedirs(self.unknown_dir, exist_ok=True)
        self.det = cv2.FaceDetectorYN.create(cfg["detector_model"], "", (320, 320), 0.75, 0.3, 50)
        self.rec = cv2.FaceRecognizerSF.create(cfg["recognizer_model"], "")
        self.lock = threading.Lock()
        self.known: dict[str, list[np.ndarray]] = {}
        self.reload()

    def _faces(self, img: np.ndarray):
        h, w = img.shape[:2]
        with self.lock:
            self.det.setInputSize((w, h))
            _, faces = self.det.detect(img)
        if faces is None:
            return []
        return sorted(faces, key=lambda f: f[2] * f[3], reverse=True)

    def _feature(self, img: np.ndarray, face) -> np.ndarray:
        with self.lock:
            aligned = self.rec.alignCrop(img, face)
            return self.rec.feature(aligned).copy()

    def reload(self) -> None:
        known = {}
        for name in sorted(os.listdir(self.dir)):
            pdir = os.path.join(self.dir, name)
            if name.startswith("_") or not os.path.isdir(pdir):
                continue
            feats = []
            for fn in os.listdir(pdir):
                img = cv2.imread(os.path.join(pdir, fn))
                if img is None:
                    continue
                faces = self._faces(img)
                if len(faces):
                    feats.append(self._feature(img, faces[0]))
            if feats:
                known[name] = feats
        self.known = known
        log.info("Face library: %d people", len(known))

    def identify(self, img: np.ndarray, event_id: str | None = None) -> tuple[str | None, float]:
        faces = self._faces(img)
        if not len(faces):
            return None, 0.0
        face = faces[0]
        if min(face[2], face[3]) < self.cfg.get("min_face_px", 40):
            return None, 0.0
        feat = self._feature(img, face)
        best, best_score = None, 0.0
        for name, feats in self.known.items():
            for f in feats:
                with self.lock:
                    s = float(self.rec.match(feat, f, cv2.FaceRecognizerSF_FR_COSINE))
                if s > best_score:
                    best, best_score = name, s
        if best_score >= self.cfg.get("threshold", 0.4):
            return best, best_score
        if event_id:  # keep unknown faces so they can be named in the UI
            x, y, w, h = [int(v) for v in face[:4]]
            pad = int(max(w, h) * 0.35)
            crop = img[max(0, y - pad):y + h + pad, max(0, x - pad):x + w + pad]
            if crop.size:
                cv2.imwrite(os.path.join(self.unknown_dir, f"{event_id}.jpg"), crop)
                self._trim_unknown()
        return None, best_score

    def _trim_unknown(self, keep: int = 200) -> None:
        files = sorted(os.listdir(self.unknown_dir))
        for fn in files[:-keep]:
            os.remove(os.path.join(self.unknown_dir, fn))

    # ------------------------------------------------------------------ library management
    def people(self) -> dict[str, list[str]]:
        out = {}
        for name in sorted(os.listdir(self.dir)):
            p = os.path.join(self.dir, name)
            if not name.startswith("_") and os.path.isdir(p):
                out[name] = sorted(os.listdir(p))
        return out

    def add_image(self, name: str, data: bytes) -> bool:
        img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if img is None or not len(self._faces(img)):
            return False
        pdir = os.path.join(self.dir, name)
        os.makedirs(pdir, exist_ok=True)
        cv2.imwrite(os.path.join(pdir, f"{int(time.time() * 1000)}.jpg"), img)
        self.reload()
        return True

    def assign_unknown(self, filename: str, name: str) -> bool:
        src = os.path.join(self.unknown_dir, os.path.basename(filename))
        if not os.path.exists(src):
            return False
        pdir = os.path.join(self.dir, name)
        os.makedirs(pdir, exist_ok=True)
        shutil.move(src, os.path.join(pdir, os.path.basename(filename)))
        self.reload()
        return True


class PlateReader:
    def __init__(self, cfg: dict):
        from .detector import YoloDetector

        self.cfg = cfg
        self.det = YoloDetector(cfg["detector_model"], labels=None)
        try:
            from fast_plate_ocr import LicensePlateRecognizer as Recognizer  # newer releases
        except ImportError:
            from fast_plate_ocr import ONNXPlateRecognizer as Recognizer  # older releases
        self.ocr = Recognizer(cfg["ocr_model"])
        self.known = {k.upper().replace(" ", ""): v for k, v in (cfg.get("known") or {}).items()}

    def _ocr(self, crop: np.ndarray) -> str:
        gray = cv2.cvtColor(crop, cv2.COLOR_BGR2GRAY)
        try:
            res = self.ocr.run(gray)
        except Exception:  # noqa: BLE001 - some models want RGB
            res = self.ocr.run(cv2.cvtColor(crop, cv2.COLOR_BGR2RGB))
        if isinstance(res, (list, tuple)) and res:
            res = res[0]
        text = getattr(res, "plate", res)
        return str(text).replace("_", "").strip().upper()

    def read(self, vehicle: np.ndarray) -> tuple[str | None, str | None]:
        """Returns (plate_text, known_name)."""
        dets = self.det.detect(vehicle, min_score=self.cfg.get("min_score", 0.5))
        if not dets:
            return None, None
        _, _, (x1, y1, x2, y2) = max(dets, key=lambda d: d[1])
        h, w = vehicle.shape[:2]
        crop = vehicle[int(y1 * h):int(y2 * h), int(x1 * w):int(x2 * w)]
        if crop.size == 0 or crop.shape[1] < 40:
            return None, None
        text = self._ocr(crop)
        if len(text) < 3:
            return None, None
        best, ratio = None, 0.0
        for plate, name in self.known.items():
            r = difflib.SequenceMatcher(None, plate, text).ratio()
            if r > ratio:
                best, ratio = name, r
        return text, (best if ratio >= 0.8 else None)
