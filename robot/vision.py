"""
On-robot inspection. The default check is deliberately simple and reliable on a demo floor:
stick RED tags on "damaged" boxes and the robot counts them; YELLOW tags mark empty slots.
Swap inspect_image() for a real model (YOLO, a vision LLM, …) without touching anything else:
it just has to return {condition, summary, count?, confidence?}.
"""

from __future__ import annotations


def _count_blobs(hsv, cv2, np, ranges, min_area):
    mask = None
    for lo, hi in ranges:
        m = cv2.inRange(hsv, np.array(lo), np.array(hi))
        mask = m if mask is None else cv2.bitwise_or(mask, m)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, np.ones((5, 5), np.uint8))
    contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
    return sum(1 for c in contours if cv2.contourArea(c) >= min_area)


def inspect_image(jpeg: bytes | None, query: str) -> dict:
    if not jpeg:
        return {"condition": "unknown", "summary": "No photo available to inspect"}
    try:
        import cv2
        import numpy as np
    except ImportError:
        return {"condition": "unknown", "summary": "Photo captured for human review (install opencv-python for on-robot checks)"}

    img = cv2.imdecode(np.frombuffer(jpeg, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        return {"condition": "unknown", "summary": "Could not decode the photo"}
    h, w = img.shape[:2]
    min_area = max(150, (w * h) // 2500)
    hsv = cv2.cvtColor(img, cv2.COLOR_BGR2HSV)
    red = _count_blobs(hsv, cv2, np, [((0, 120, 80), (10, 255, 255)), ((170, 120, 80), (180, 255, 255))], min_area)
    yellow = _count_blobs(hsv, cv2, np, [((20, 120, 120), (35, 255, 255))], min_area)

    wants_stock = any(k in query.lower() for k in ("empty", "stock", "missing", "gap", "restock"))
    parts = []
    if red:
        parts.append(f"{red} damage tag{'s' if red != 1 else ''}")
    if yellow:
        parts.append(f"{yellow} empty-slot tag{'s' if yellow != 1 else ''}")
    issue = yellow > 0 if wants_stock else red > 0
    return {
        "condition": "issue" if issue else "ok",
        "summary": ", ".join(parts) + " detected" if parts else "No damage or empty-slot tags detected",
        "count": red + yellow,
        "confidence": 0.8,
    }
