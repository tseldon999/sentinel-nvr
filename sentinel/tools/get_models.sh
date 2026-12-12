#!/usr/bin/env bash
# Downloads/exports the models Sentinel uses into /opt/sentinel/models.
#   YOLO=yolo11s ./get_models.sh   # pick a bigger model (n < s < m) for better accuracy, more CPU
#   PACKAGE_MODEL=yolov8m-worldv2 ./get_models.sh   # bigger package model (s default; m more accurate, ~2x slower)
#   PACKAGE_PROMPTS="package,cardboard box,parcel,amazon bag" FORCE_PACKAGES=1 ./get_models.sh   # rebuild with new words
set -euo pipefail
DEST="${DEST:-/opt/sentinel/models}"
YOLO="${YOLO:-yolo11n}"
IMGSZ="${IMGSZ:-640}"
mkdir -p "$DEST"

PACKAGE_MODEL="${PACKAGE_MODEL:-yolov8s-worldv2}"
PACKAGE_PROMPTS="${PACKAGE_PROMPTS:-package,cardboard box,parcel,mailer bag,shipping envelope}"
NEED_YOLO=0; [ -f "$DEST/$YOLO.onnx" ] || NEED_YOLO=1
NEED_PKG=0; { [ -f "$DEST/packages-world.onnx" ] && [ -z "${FORCE_PACKAGES:-}" ]; } || NEED_PKG=1

if (( NEED_YOLO || NEED_PKG )); then
  TMP=$(mktemp -d)
  trap 'rm -rf "$TMP"' EXIT
  echo "==> Preparing a temporary export environment (CPU PyTorch; a few minutes)"
  if (( NEED_PKG )) && ! command -v git >/dev/null; then
    echo "==> Installing git (the package model's text encoder is fetched with it)"
    apt-get install -y -qq git >/dev/null 2>&1 || { apt-get update -qq && apt-get install -y -qq git >/dev/null; }
  fi
  python3 -m venv "$TMP/venv"
  "$TMP/venv/bin/pip" install -q --upgrade pip
  "$TMP/venv/bin/pip" install -q torch torchvision --index-url https://download.pytorch.org/whl/cpu
  "$TMP/venv/bin/pip" install -q ultralytics onnx onnxslim
  if (( NEED_YOLO )); then
    echo "==> Exporting $YOLO to ONNX"
    (cd "$TMP" && "$TMP/venv/bin/yolo" export model="$YOLO.pt" format=onnx imgsz="$IMGSZ" >/dev/null)
    cp "$TMP/$YOLO.onnx" "$DEST/$YOLO.onnx"
    echo "    saved $DEST/$YOLO.onnx"
  fi
  if (( NEED_PKG )); then
    # YOLO-World is open-vocabulary: it detects whatever the prompts describe, no training needed.
    echo "==> Building the package detector ($PACKAGE_MODEL, prompts: $PACKAGE_PROMPTS)"
    "$TMP/venv/bin/pip" install -q "git+https://github.com/ultralytics/CLIP.git"
    (cd "$TMP" && PROMPTS="$PACKAGE_PROMPTS" MODEL="$PACKAGE_MODEL" IMGSZ="$IMGSZ" "$TMP/venv/bin/python" - <<'PY'
import os
from ultralytics import YOLOWorld
m = YOLOWorld(os.environ["MODEL"] + ".pt")
m.set_classes([p.strip() for p in os.environ["PROMPTS"].split(",") if p.strip()])
m.export(format="onnx", imgsz=int(os.environ["IMGSZ"]), simplify=True)
PY
    ) >/dev/null
    cp "$TMP/$PACKAGE_MODEL.onnx" "$DEST/packages-world.onnx"
    echo "    saved $DEST/packages-world.onnx"
  fi
fi

ZOO=https://media.githubusercontent.com/media/opencv/opencv_zoo/main/models
for f in face_detection_yunet/face_detection_yunet_2023mar.onnx face_recognition_sface/face_recognition_sface_2021dec.onnx; do
  out="$DEST/$(basename "$f")"
  if [ ! -s "$out" ]; then
    echo "==> Downloading $(basename "$f")"
    curl -fsSL -o "$out" "$ZOO/$f"
  fi
done

chown -R sentinel:sentinel "$DEST" 2>/dev/null || true
echo "==> Models ready in $DEST"
ls -lh "$DEST"
