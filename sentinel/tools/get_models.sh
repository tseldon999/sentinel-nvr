#!/usr/bin/env bash
# Downloads/exports the models Sentinel uses into /opt/sentinel/models.
#   YOLO=yolo11s ./get_models.sh   # pick a bigger model (n < s < m) for better accuracy, more CPU
set -euo pipefail
DEST="${DEST:-/opt/sentinel/models}"
YOLO="${YOLO:-yolo11n}"
IMGSZ="${IMGSZ:-640}"
mkdir -p "$DEST"

if [ ! -f "$DEST/$YOLO.onnx" ]; then
  echo "==> Exporting $YOLO to ONNX (temporary venv, CPU PyTorch; takes a few minutes)"
  TMP=$(mktemp -d)
  python3 -m venv "$TMP/venv"
  "$TMP/venv/bin/pip" install -q --upgrade pip
  "$TMP/venv/bin/pip" install -q torch torchvision --index-url https://download.pytorch.org/whl/cpu
  "$TMP/venv/bin/pip" install -q ultralytics onnx onnxslim
  (cd "$TMP" && "$TMP/venv/bin/yolo" export model="$YOLO.pt" format=onnx imgsz="$IMGSZ" >/dev/null)
  cp "$TMP/$YOLO.onnx" "$DEST/$YOLO.onnx"
  rm -rf "$TMP"
  echo "    saved $DEST/$YOLO.onnx"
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
