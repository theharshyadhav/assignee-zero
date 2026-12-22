# Building the rover

The software only needs a robot that can drive, turn and take a photo. Pick the level that matches what you can get by Tuesday.

## Level 0: no hardware (works today)

Run `robot/bridge.py --driver dry-run --camera 0` on your laptop. The laptop webcam takes the "evidence" photos and the
whole Jira loop runs for real. Good for development and as a backup if hardware fails on demo day.

## Level 1: phone on an RC car (half a day)

Tape an old Android phone running the free **IP Webcam** app to any toy car. Use `--driver dry-run` and
`--camera http://<phone-ip>:8080/shot.jpg`, and drive the car by hand following the route on the dashboard. The photos and
reports are real; only the steering is manual. Say so honestly in the video.

## Level 2: ESP32 rover (1–2 days, recommended)

### Parts

| Part | Notes |
|---|---|
| ESP32 dev board (ESP32-WROOM-32) | Any 30/38-pin DevKit |
| L298N motor driver (or TB6612FNG) | TB6612 is more efficient if you can get it |
| 2WD robot car chassis kit | 2 × TT gear motors, wheels, caster, battery holder |
| 2 × 18650 Li-ion cells + holder (2S, ~7.4 V) | Or 6 × AA (≈ 9 V) |
| SG90 micro servo + a small paddle/hook | Optional "gripper" for transport missions |
| 100 kΩ + 33 kΩ resistors | Optional battery monitor |
| Phone with IP Webcam, or ESP32-CAM, or USB webcam on the laptop | Camera for evidence photos |
| Jumper wires, double-sided tape, zip ties | |
| Red and yellow sticky notes | Damage tags and empty-slot tags for the vision check |

Indian hobby electronics shops (and Robu.in, Robocraze, Amazon) stock all of these as standard parts.

### Wiring (matches `firmware/esp32_rover/esp32_rover.ino`)

| L298N | ESP32 |
|---|---|
| ENA | GPIO 25 |
| IN1 / IN2 | GPIO 26 / 27 |
| ENB | GPIO 32 |
| IN3 / IN4 | GPIO 33 / 4 |
| GND | GND (common ground with the battery!) |
| 12V in | Battery + |
| 5V out | ESP32 VIN (only if the L298N 5 V jumper is on and battery ≤ 12 V) |

Servo signal → GPIO 18 (servo power from 5 V). Battery divider: battery+ → 100 kΩ → GPIO 34 → 33 kΩ → GND.
Remove the ENA/ENB jumpers on the L298N so the ESP32 controls speed.

### Flash

1. Arduino IDE → Boards Manager → install **esp32 by Espressif**.
2. Open `firmware/esp32_rover/esp32_rover.ino`. Leave `WIFI_SSID` empty to make the rover its own hotspot, or enter your
   phone hotspot. Change `AP_PASS`.
3. Board: *ESP32 Dev Module* → Upload → open Serial Monitor at 115200 to see the IP.
4. Test from the laptop (connected to the rover's Wi-Fi): `curl "http://192.168.4.1/drive?l=180&r=180&ms=400"`.
   If a wheel spins backwards, swap that motor's two wires.

### Calibrate and run

```bash
cd robot
python calibrate.py --driver esp32 --esp32-url http://192.168.4.1
python bridge.py --dispatch https://<dispatch> --token <token> --driver esp32 \
  --esp32-url http://192.168.4.1 --camera http://<phone-ip>:8080/shot.jpg \
  --speed <measured> --turn-rate <measured> --metres-per-unit 0.25
```

With the laptop on the rover's hotspot it has no internet. Either put the rover on your phone hotspot (fill in
`WIFI_SSID`) so the laptop, rover and phone camera share one network with internet, or give the laptop a second
connection (USB tethering).

## The demo floor

With `--metres-per-unit 0.25` the 12 × 10 m site map becomes a 3 × 2.5 m floor:

* Mark the **main corridor** with tape 1.94 m from the top edge (7.75 × 0.25).
* Racks A, B, C are cardboard boxes/shoeboxes at x = 1.0 m, 1.75 m, 2.5 m; bays 1–4 at y = 0.375, 0.75, 1.125, 1.5 m.
* **Dock** at (0.25 m, 2.25 m), **stations 1–3** at x = 1.0 / 1.75 / 2.5 m, y = 2.25 m. Label them with paper signs; they look great on camera.
* Put **red sticky notes** on "damaged" boxes and **yellow** ones in "empty" slots so the on-robot check finds them.

Dead reckoning drifts. Start every mission from the dock facing +x (right), and keep missions short (one shelf) for
the video. Wheel encoders or AprilTags are the "what's next" upgrade.

## Safety

* Test with the wheels off the ground first.
* Keep a hand near the battery switch; the dead-man timer stops the motors if the bridge dies, but a physical switch is your real E-stop.
* Never leave Li-ion cells charging unattended.
