#!/usr/bin/env python3
"""
Assignee Zero robot bridge.

Runs on the robot's brain (a laptop, Raspberry Pi or phone with Termux). It pulls missions
from Zero Dispatch, drives the robot, takes photos, and reports every step back, which
Zero Dispatch turns into live updates and a report on the Jira work item.

    python bridge.py --dispatch https://your-dispatch.example.com --token <ROBOT_TOKEN> \
        --driver esp32 --esp32-url http://192.168.4.1 --camera 0

Safety model:
  * Motors only ever run in short timed bursts (<= 0.3 s). If the bridge, Wi-Fi or laptop dies,
    the robot stops on its own within a fraction of a second (the firmware enforces it too).
  * A stop from Jira, Rovo or the dashboard reaches the robot on the next heartbeat (~1 s).
  * Ctrl+C stops the motors before exiting.
"""

from __future__ import annotations

import argparse
import math
import os
import signal
import sys
import threading
import time
from dataclasses import dataclass, field

import requests

from drivers import make_driver
from camera import make_camera
from vision import inspect_image

VERSION = "1.0.0"


@dataclass
class Pose:
    x: float
    y: float
    heading: float = 0.0  # degrees: 0 = +x (east on the map), 90 = +y (south)


@dataclass
class Shared:
    pose: Pose
    battery: float | None = None
    status: str = "idle"
    mission_id: str | None = None
    abort: set = field(default_factory=set)
    lock: threading.Lock = field(default_factory=threading.Lock)


class Aborted(Exception):
    pass


class Bridge:
    def __init__(self, args):
        self.args = args
        self.base = args.dispatch.rstrip("/") + "/api/robot"
        self.http = requests.Session()
        self.http.headers["Authorization"] = f"Bearer {args.token}"
        self.http.headers["User-Agent"] = f"assignee-zero-bridge/{VERSION}"
        self.driver = make_driver(args)
        self.camera = make_camera(args.camera)
        self.shared = Shared(pose=Pose(args.start_x, args.start_y, 0.0))
        self.running = True
        self.scale = args.metres_per_unit  # real metres per map metre

    # --- HTTP -----------------------------------------------------------------

    def post(self, path, json=None, data=None, headers=None, params=None, timeout=10):
        r = self.http.post(self.base + path, json=json, data=data, headers=headers, params=params, timeout=timeout)
        if r.status_code == 204:
            return None
        if r.status_code == 401:
            sys.exit("Zero Dispatch rejected the robot token. Check --token and ROBOT_TOKENS on the server.")
        r.raise_for_status()
        return r.json()

    def heartbeat_loop(self):
        while self.running:
            try:
                with self.shared.lock:
                    pose = self.shared.pose
                    body = {
                        "name": self.args.name,
                        "battery": self.driver.battery_percent(),
                        "pose": {"x": round(pose.x, 3), "y": round(pose.y, 3), "heading": round(pose.heading)},
                        "status": self.shared.status,
                        "capabilities": self.driver.capabilities + (["camera"] if self.camera else []),
                    }
                res = self.post("/heartbeat", json=body, timeout=5)
                with self.shared.lock:
                    self.shared.abort = set(res.get("abort", []))
            except requests.RequestException as e:
                print(f"[heartbeat] {e.__class__.__name__}: {e}")
            time.sleep(1.0)

    # --- mission execution ----------------------------------------------------

    def check_abort(self, mission_id):
        with self.shared.lock:
            if mission_id in self.shared.abort:
                raise Aborted()

    def step(self, mission_id, index, status, message=None, result=None):
        with self.shared.lock:
            pose = self.shared.pose
        body = {"stepIndex": index, "status": status, "message": message, "pose": {"x": pose.x, "y": pose.y, "heading": pose.heading}}
        if result:
            body["result"] = result
        res = self.post(f"/missions/{mission_id}/step", json=body)
        if res and res.get("abort"):
            with self.shared.lock:
                self.shared.abort.add(mission_id)

    def set_pose(self, **kw):
        with self.shared.lock:
            for k, v in kw.items():
                setattr(self.shared.pose, k, v)

    def drive_to(self, mission_id, waypoint):
        pose = self.shared.pose
        dx, dy = waypoint["x"] - pose.x, waypoint["y"] - pose.y
        dist = math.hypot(dx, dy)
        if dist < 0.02:
            return
        target_heading = math.degrees(math.atan2(dy, dx))
        turn = (target_heading - pose.heading + 540) % 360 - 180  # shortest signed turn
        if abs(turn) > 2:
            self.driver.turn(turn, abort=lambda: self.check_abort(mission_id))
            self.set_pose(heading=target_heading)
        start_x, start_y = pose.x, pose.y
        # Dead reckoning: the pose follows the commanded move so Jira and the dashboard show
        # the robot moving. Replace with encoder odometry if your robot has it.
        self.driver.forward(
            dist * self.scale,
            abort=lambda: self.check_abort(mission_id),
            on_progress=lambda frac: self.set_pose(x=start_x + dx * frac, y=start_y + dy * frac),
        )
        self.set_pose(x=waypoint["x"], y=waypoint["y"], heading=target_heading)

    def face(self, heading):
        if heading is None:
            return
        turn = (heading - self.shared.pose.heading + 540) % 360 - 180
        if abs(turn) > 2:
            self.driver.turn(turn)
            self.set_pose(heading=heading)

    def run(self, mission):
        mid = mission["id"]
        print(f"\n=== Mission {mid[:8]} · {mission.get('issueKey') or 'ad-hoc'} · {mission['title']}")
        with self.shared.lock:
            self.shared.status, self.shared.mission_id = "busy", mid
        last_photo = None
        try:
            for s in mission["steps"]:
                if s["status"] == "done":
                    continue
                idx, action = s["index"], s["action"]
                print(f"  → [{idx + 1}/{len(mission['steps'])}] {s['label']}")
                self.check_abort(mid)
                self.step(mid, idx, "started", f"{s['label']}…")
                result, message = None, None

                if action == "goto":
                    for wp in s.get("waypoints") or []:
                        self.check_abort(mid)
                        self.drive_to(mid, wp)
                        self.step(mid, idx, "started", f"Driving · ({wp['x']:.1f}, {wp['y']:.1f})")
                    self.face(s.get("heading"))
                    message = f"Arrived at {s['targetLabel']}"

                elif action == "photo":
                    if self.camera:
                        jpeg = self.camera.capture()
                        last_photo = jpeg
                        self.post(
                            f"/missions/{mid}/evidence",
                            data=jpeg,
                            headers={"Content-Type": "image/jpeg"},
                            params={"step": idx, "caption": f"{s['targetLabel']}" + (f" · {s['note']}" if s.get("note") else "")},
                            timeout=30,
                        )
                        message = f"Photo captured at {s['targetLabel']}"
                    else:
                        message = "No camera attached; photo skipped"

                elif action == "inspect":
                    result = inspect_image(last_photo, s.get("query") or "")
                    message = f"{s['targetLabel']}: {result['summary']}"

                elif action in ("pick", "place"):
                    self.driver.gripper("close" if action == "pick" else "open")
                    message = f"{'Picked up' if action == 'pick' else 'Placed'} {s.get('item') or 'item'}"

                self.step(mid, idx, "done", message, result)
            self.post(f"/missions/{mid}/complete", json={"result": "success"})
            print("=== Mission complete")
        except Aborted:
            self.driver.stop()
            p = self.shared.pose
            self.post(f"/missions/{mid}/complete", json={"result": "aborted", "summary": f"Stopped on request near ({p.x:.1f}, {p.y:.1f})."})
            print("=== Mission stopped on request")
        except Exception as e:  # report the failure instead of leaving Jira waiting
            self.driver.stop()
            print(f"=== Mission failed: {e}")
            try:
                self.post(f"/missions/{mid}/complete", json={"result": "failed", "summary": f"Robot error: {e}"})
            except requests.RequestException:
                pass
        finally:
            with self.shared.lock:
                self.shared.status, self.shared.mission_id = "idle", None

    def main(self):
        print(f"Assignee Zero bridge {VERSION} · driver={self.driver.name} · camera={'yes' if self.camera else 'no'} · {self.args.dispatch}")
        threading.Thread(target=self.heartbeat_loop, daemon=True).start()
        while self.running:
            try:
                res = self.post("/claim")
                if res and res.get("mission"):
                    self.run(res["mission"])
                else:
                    time.sleep(1.0)
            except requests.RequestException as e:
                print(f"[claim] {e.__class__.__name__}: {e}")
                time.sleep(2.0)

    def shutdown(self, *_):
        self.running = False
        self.driver.stop()
        print("\nMotors stopped. Bye.")
        sys.exit(0)


def parse_args(argv=None):
    p = argparse.ArgumentParser(description="Assignee Zero robot bridge")
    p.add_argument("--dispatch", default=os.environ.get("DISPATCH_URL"), help="Zero Dispatch URL (env DISPATCH_URL)")
    p.add_argument("--token", default=os.environ.get("ROBOT_TOKEN"), help="This robot's token from ROBOT_TOKENS (env ROBOT_TOKEN)")
    p.add_argument("--name", default=os.environ.get("ROBOT_NAME", "Zero-1"), help="Display name in Jira and the dashboard")
    p.add_argument("--driver", choices=["dry-run", "esp32", "serial"], default=os.environ.get("ROBOT_DRIVER", "dry-run"))
    p.add_argument("--esp32-url", default=os.environ.get("ESP32_URL", "http://192.168.4.1"))
    p.add_argument("--serial-port", default=os.environ.get("SERIAL_PORT", "/dev/ttyUSB0"))
    p.add_argument("--camera", default=os.environ.get("CAMERA", ""), help="'0' for the first webcam, or an http(s) URL that returns a JPEG (e.g. phone IP Webcam /shot.jpg)")
    p.add_argument("--speed", type=float, default=float(os.environ.get("ROBOT_SPEED_MPS", "0.25")), help="Measured straight-line speed in m/s at --power")
    p.add_argument("--turn-rate", type=float, default=float(os.environ.get("ROBOT_TURN_DPS", "180")), help="Measured spin rate in degrees/s at --power")
    p.add_argument("--power", type=int, default=int(os.environ.get("ROBOT_POWER", "180")), help="Motor PWM 0-255")
    p.add_argument("--metres-per-unit", type=float, default=float(os.environ.get("METRES_PER_UNIT", "0.25")), help="Real metres per site-map metre (0.25 → the 12×10 map fits in 3×2.5 m)")
    p.add_argument("--start-x", type=float, default=1.0)
    p.add_argument("--start-y", type=float, default=9.0)
    args = p.parse_args(argv)
    if not args.dispatch or not args.token:
        p.error("--dispatch and --token are required (or set DISPATCH_URL and ROBOT_TOKEN)")
    return args


if __name__ == "__main__":
    bridge = Bridge(parse_args())
    signal.signal(signal.SIGINT, bridge.shutdown)
    signal.signal(signal.SIGTERM, bridge.shutdown)
    bridge.main()
