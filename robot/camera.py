"""
Cameras. Two options:
  * a USB/laptop webcam via OpenCV: --camera 0
  * any URL that returns a JPEG snapshot: --camera http://192.168.1.20:8080/shot.jpg
    (the free "IP Webcam" Android app does this, so an old phone taped to the robot works)
"""

from __future__ import annotations


class UrlCamera:
    def __init__(self, url):
        import requests

        self.url = url
        self.http = requests.Session()

    def capture(self) -> bytes:
        r = self.http.get(self.url, timeout=5)
        r.raise_for_status()
        return r.content


class OpenCvCamera:
    def __init__(self, index):
        import cv2

        self.cv2 = cv2
        self.cap = cv2.VideoCapture(index)
        if not self.cap.isOpened():
            raise RuntimeError(f"Could not open camera {index}")

    def capture(self) -> bytes:
        for _ in range(4):  # drop stale buffered frames
            self.cap.grab()
        ok, frame = self.cap.read()
        if not ok:
            raise RuntimeError("Camera returned no frame")
        ok, jpeg = self.cv2.imencode(".jpg", frame, [self.cv2.IMWRITE_JPEG_QUALITY, 85])
        return jpeg.tobytes()


def make_camera(spec: str):
    if not spec:
        return None
    if spec.startswith(("http://", "https://")):
        return UrlCamera(spec)
    return OpenCvCamera(int(spec))
