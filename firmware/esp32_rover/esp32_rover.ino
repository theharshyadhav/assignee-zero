// Assignee Zero · ESP32 rover firmware
//
// Hardware: any ESP32 dev board + L298N (or TB6612FNG) motor driver + 2 DC gear motors,
// optional SG90 servo gripper, optional battery divider on GPIO34.
//
// Control (from robot/bridge.py) over Wi-Fi HTTP or USB serial:
//   HTTP  GET /drive?l=-255..255&r=-255..255&ms=1..500   GET /stop   GET /grip?pos=0..180   GET /status
//   Serial  "D <l> <r> <ms>"   "S"   "G <pos>"
//
// Safety: every drive command has a hard time limit (max 500 ms). If commands stop arriving
// (bridge crashed, Wi-Fi dropped, laptop closed) the motors stop by themselves.

#include <WiFi.h>
#include <WebServer.h>

// ---- Wi-Fi ------------------------------------------------------------------
// Leave WIFI_SSID empty to create the robot's own hotspot (connect the laptop to it,
// bridge uses --esp32-url http://192.168.4.1). Or fill in your router/phone hotspot.
const char* WIFI_SSID = "";
const char* WIFI_PASS = "";
const char* AP_SSID = "AssigneeZero-Rover";
const char* AP_PASS = "zero-rover-1";  // change this (min 8 chars)

// ---- Pins (L298N) -------------------------------------------------------------
const int ENA = 25, IN1 = 26, IN2 = 27;  // left motor
const int ENB = 32, IN3 = 33, IN4 = 4;   // right motor
const int SERVO_PIN = 18;                // gripper servo (optional)
const int BATTERY_PIN = 34;              // battery via 100k/33k divider (optional)
const float BATTERY_DIVIDER = (100.0 + 33.0) / 33.0;
const float BATTERY_EMPTY_V = 6.4, BATTERY_FULL_V = 8.4;  // 2S Li-ion

const int MAX_COMMAND_MS = 500;
const int PWM_FREQ = 20000, PWM_BITS = 8;
const int SERVO_FREQ = 50, SERVO_BITS = 16;

WebServer server(80);
unsigned long stopAt = 0;
bool moving = false;

#if ESP_ARDUINO_VERSION_MAJOR >= 3
void pwmSetup(int pin, int freq, int bits, int /*channel*/) { ledcAttach(pin, freq, bits); }
void pwmWrite(int pin, int /*channel*/, uint32_t duty) { ledcWrite(pin, duty); }
#else
void pwmSetup(int pin, int freq, int bits, int channel) { ledcSetup(channel, freq, bits); ledcAttachPin(pin, channel); }
void pwmWrite(int /*pin*/, int channel, uint32_t duty) { ledcWrite(channel, duty); }
#endif

void setMotor(int en, int ch, int inA, int inB, int speed) {
  speed = constrain(speed, -255, 255);
  digitalWrite(inA, speed > 0 ? HIGH : LOW);
  digitalWrite(inB, speed < 0 ? HIGH : LOW);
  pwmWrite(en, ch, abs(speed));
}

void stopMotors() {
  setMotor(ENA, 0, IN1, IN2, 0);
  setMotor(ENB, 1, IN3, IN4, 0);
  moving = false;
  stopAt = 0;
}

void drive(int left, int right, int ms) {
  ms = constrain(ms, 1, MAX_COMMAND_MS);
  setMotor(ENA, 0, IN1, IN2, left);
  setMotor(ENB, 1, IN3, IN4, right);
  moving = (left != 0 || right != 0);
  stopAt = millis() + ms;
}

void grip(int pos) {
  pos = constrain(pos, 0, 180);
  // 0.5 ms .. 2.5 ms pulse in a 20 ms frame
  uint32_t duty = (uint32_t)((500.0 + pos * 2000.0 / 180.0) / 20000.0 * 65535.0);
  pwmWrite(SERVO_PIN, 2, duty);
}

int batteryPercent() {
  int raw = analogRead(BATTERY_PIN);
  if (raw < 50) return -1;  // nothing connected
  float v = raw / 4095.0 * 3.3 * BATTERY_DIVIDER;
  return constrain((int)((v - BATTERY_EMPTY_V) / (BATTERY_FULL_V - BATTERY_EMPTY_V) * 100.0), 0, 100);
}

void handleDrive() {
  drive(server.arg("l").toInt(), server.arg("r").toInt(), server.hasArg("ms") ? server.arg("ms").toInt() : 200);
  server.send(200, "application/json", "{\"ok\":true}");
}

void handleStop() {
  stopMotors();
  server.send(200, "application/json", "{\"ok\":true}");
}

void handleGrip() {
  grip(server.arg("pos").toInt());
  server.send(200, "application/json", "{\"ok\":true}");
}

void handleStatus() {
  int b = batteryPercent();
  String body = String("{\"ok\":true,\"moving\":") + (moving ? "true" : "false") +
                ",\"uptimeMs\":" + millis() + ",\"battery\":" + (b < 0 ? String("null") : String(b)) + "}";
  server.send(200, "application/json", body);
}

void handleSerial() {
  static String line;
  while (Serial.available()) {
    char c = Serial.read();
    if (c != '\n') { line += c; continue; }
    line.trim();
    if (line.startsWith("D")) {
      int l = 0, r = 0, ms = 200;
      sscanf(line.c_str(), "D %d %d %d", &l, &r, &ms);
      drive(l, r, ms);
    } else if (line.startsWith("S")) {
      stopMotors();
    } else if (line.startsWith("G")) {
      int pos = 90;
      sscanf(line.c_str(), "G %d", &pos);
      grip(pos);
    }
    line = "";
  }
}

void setup() {
  Serial.begin(115200);
  pinMode(IN1, OUTPUT); pinMode(IN2, OUTPUT); pinMode(IN3, OUTPUT); pinMode(IN4, OUTPUT);
  pwmSetup(ENA, PWM_FREQ, PWM_BITS, 0);
  pwmSetup(ENB, PWM_FREQ, PWM_BITS, 1);
  pwmSetup(SERVO_PIN, SERVO_FREQ, SERVO_BITS, 2);
  stopMotors();
  grip(120);

  if (strlen(WIFI_SSID) > 0) {
    WiFi.mode(WIFI_STA);
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    Serial.print("Connecting to Wi-Fi");
    for (int i = 0; i < 40 && WiFi.status() != WL_CONNECTED; i++) { delay(250); Serial.print("."); }
    Serial.println();
  }
  if (WiFi.status() == WL_CONNECTED) {
    Serial.print("Rover IP: "); Serial.println(WiFi.localIP());
  } else {
    WiFi.mode(WIFI_AP);
    WiFi.softAP(AP_SSID, AP_PASS);
    Serial.print("Hotspot "); Serial.print(AP_SSID); Serial.print(" · IP "); Serial.println(WiFi.softAPIP());
  }

  server.on("/drive", handleDrive);
  server.on("/stop", handleStop);
  server.on("/grip", handleGrip);
  server.on("/status", handleStatus);
  server.begin();
}

void loop() {
  server.handleClient();
  handleSerial();
  if (stopAt && (long)(millis() - stopAt) >= 0) stopMotors();  // deadman: every command expires
}
