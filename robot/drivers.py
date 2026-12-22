"""
Motor drivers. Every driver moves in short timed bursts so that a lost connection,
a crash or an abort stops the robot within a fraction of a second.

  dry-run : no hardware; prints and waits (use it to test the whole Jira loop on a laptop)
  esp32   : talks HTTP to firmware/esp32_rover (Wi-Fi rover with an L298N/TB6612 driver)
  serial  : talks to the same firmware over USB serial (Arduino-style boards or a wired ESP32)
"""

from __future__ import annotations

import time

BURST_S = 0.3  # longest single motor command


class Driver:
    name = "base"
    capabilities = ["drive"]

    def __init__(self, args):
        self.speed = args.speed  # m/s at args.power
        self.turn_rate = args.turn_rate  # deg/s at args.power
        self.power = max(60, min(255, args.power))

    # Subclasses implement _motors(left, right, seconds), _stop(), and optionally _grip(pos).
    def _motors(self, left: int, right: int, seconds: float):
        raise NotImplementedError

    def _stop(self):
        pass

    def _grip(self, position: str):
        time.sleep(1.5)

    def battery_percent(self):
        return None

    def run_for(self, left, right, seconds, abort=None, on_progress=None):
        elapsed = 0.0
        while elapsed < seconds - 1e-3:
            if abort:
                try:
                    abort()
                except Exception:
                    self.stop()
                    raise
            burst = min(BURST_S, seconds - elapsed)
            self._motors(left, right, burst)
            elapsed += burst
            if on_progress:
                on_progress(min(1.0, elapsed / seconds))
        self._stop()
        return elapsed

    def forward(self, metres, abort=None, on_progress=None):
        seconds = abs(metres) / self.speed
        sign = 1 if metres >= 0 else -1
        return self.run_for(sign * self.power, sign * self.power, seconds, abort, on_progress)

    def turn(self, degrees, abort=None):
        seconds = abs(degrees) / self.turn_rate
        # positive degrees = clockwise on the map (towards +y), i.e. right turn
        left, right = (self.power, -self.power) if degrees > 0 else (-self.power, self.power)
        return self.run_for(left, right, seconds, abort)

    def gripper(self, position):
        self._grip(position)

    def stop(self):
        try:
            self._stop()
        except Exception as e:  # stopping must never raise
            print(f"[driver] stop failed: {e}")


class DryRunDriver(Driver):
    name = "dry-run"
    capabilities = ["drive", "gripper"]

    def _motors(self, left, right, seconds):
        time.sleep(seconds)


class Esp32HttpDriver(Driver):
    name = "esp32"
    capabilities = ["drive", "gripper"]

    def __init__(self, args):
        super().__init__(args)
        import requests

        self.http = requests.Session()
        self.url = args.esp32_url.rstrip("/")
        self._battery = None

    def _motors(self, left, right, seconds):
        ms = int(seconds * 1000)
        r = self.http.get(f"{self.url}/drive", params={"l": left, "r": right, "ms": ms}, timeout=2)
        r.raise_for_status()
        time.sleep(seconds)

    def _stop(self):
        self.http.get(f"{self.url}/stop", timeout=2)

    def _grip(self, position):
        self.http.get(f"{self.url}/grip", params={"pos": 30 if position == "close" else 120}, timeout=2)
        time.sleep(1.0)

    def battery_percent(self):
        try:
            status = self.http.get(f"{self.url}/status", timeout=1).json()
            return status.get("battery")
        except Exception:
            return None


class SerialDriver(Driver):
    name = "serial"
    capabilities = ["drive", "gripper"]

    def __init__(self, args):
        super().__init__(args)
        import serial  # pyserial

        self.port = serial.Serial(args.serial_port, 115200, timeout=1)
        time.sleep(2.0)  # many boards reset when the port opens

    def _send(self, line):
        self.port.write((line + "\n").encode())

    def _motors(self, left, right, seconds):
        self._send(f"D {left} {right} {int(seconds * 1000)}")
        time.sleep(seconds)

    def _stop(self):
        self._send("S")

    def _grip(self, position):
        self._send(f"G {30 if position == 'close' else 120}")
        time.sleep(1.0)


def make_driver(args) -> Driver:
    return {"dry-run": DryRunDriver, "esp32": Esp32HttpDriver, "serial": SerialDriver}[args.driver](args)
