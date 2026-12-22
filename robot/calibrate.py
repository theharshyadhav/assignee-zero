#!/usr/bin/env python3
"""
Measures your rover's real speed and turn rate so missions land on the right shelf.
Put the robot on the floor with ~1.5 m of space in front of it, then:

    python calibrate.py --driver esp32 --esp32-url http://192.168.4.1 --power 180
"""

import argparse

from drivers import make_driver


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--driver", choices=["esp32", "serial"], default="esp32")
    p.add_argument("--esp32-url", default="http://192.168.4.1")
    p.add_argument("--serial-port", default="/dev/ttyUSB0")
    p.add_argument("--power", type=int, default=180)
    p.add_argument("--seconds", type=float, default=2.0)
    a = p.parse_args()
    a.speed, a.turn_rate = 1.0, 1.0  # placeholders; we measure them now
    d = make_driver(a)

    input(f"Robot will drive straight for {a.seconds}s. Press Enter when clear…")
    d.run_for(a.power, a.power, a.seconds)
    cm = float(input("How many centimetres did it travel? "))
    speed = cm / 100 / a.seconds

    input(f"Robot will spin right for {a.seconds / 2}s. Press Enter when clear…")
    d.run_for(a.power, -a.power, a.seconds / 2)
    deg = float(input("Roughly how many degrees did it turn? "))
    rate = deg / (a.seconds / 2)

    print("\nUse these with bridge.py:")
    print(f"  --power {a.power} --speed {speed:.3f} --turn-rate {rate:.0f}")


if __name__ == "__main__":
    main()
