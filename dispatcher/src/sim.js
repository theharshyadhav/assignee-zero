// Built-in simulated robot ("Zero-Sim"). It speaks to the Fleet exactly like a real robot
// does over HTTP (heartbeat → claim → step events → evidence → complete), so judges and
// developers can run the full Jira → robot → Jira loop without hardware.

import { shelfFinding, shelfFrame, sceneFrame, simulateShelf } from './evidence.js';
import { TERMINAL } from './store.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class SimRobot {
  constructor({ fleet, map, config, id = 'zero-sim', name = 'Zero-Sim' }) {
    this.fleet = fleet;
    this.map = map;
    this.config = config;
    this.id = id;
    this.name = name;
    const dock = map.places.get('dock').approach;
    this.pose = { x: dock.x, y: dock.y, heading: 0 };
    this.battery = 100;
    this.running = false;
    this.speed = map.speedMps * config.simSpeed;
  }

  start() {
    if (this.config.simMode === 'off' || this.running) return;
    this.running = true;
    this.loop().catch((error) => console.error('[sim] crashed:', error));
  }

  stop() {
    this.running = false;
  }

  beat(status) {
    return this.fleet.heartbeat(this.id, {
      name: this.name,
      kind: 'sim',
      battery: Math.round(this.battery),
      pose: this.pose,
      status,
      capabilities: ['drive', 'camera', 'inspect', 'gripper'],
    });
  }

  async loop() {
    while (this.running) {
      this.beat('idle');
      const mission = this.fleet.claimNext(this.id);
      if (mission) {
        try {
          await this.run(mission);
        } catch (error) {
          if (error.message !== 'aborted') console.error('[sim] mission error:', error);
        }
      } else {
        this.battery = Math.min(100, this.battery + 0.5); // charging at dock
        await sleep(500);
      }
    }
  }

  checkAbort(mission) {
    if (TERMINAL.has(mission.status)) throw new Error('aborted');
    const { abort } = this.beat('busy');
    if (abort.includes(mission.id)) {
      this.fleet.complete(this.id, mission.id, { result: 'aborted', summary: `Stopped at (${this.pose.x.toFixed(1)}, ${this.pose.y.toFixed(1)}) on request.` });
      throw new Error('aborted');
    }
  }

  async wait(mission, ms) {
    const end = Date.now() + ms / this.config.simSpeed;
    while (Date.now() < end) {
      this.checkAbort(mission);
      await sleep(Math.min(200, end - Date.now()));
    }
  }

  async drive(mission, waypoints) {
    for (const target of waypoints) {
      const dx = target.x - this.pose.x;
      const dy = target.y - this.pose.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 0.01) continue;
      this.pose.heading = Math.round((Math.atan2(dy, dx) * 180) / Math.PI);
      const steps = Math.max(1, Math.ceil(dist / (this.speed * 0.2)));
      for (let i = 1; i <= steps; i++) {
        this.pose.x = this.pose.x + dx / steps;
        this.pose.y = this.pose.y + dy / steps;
        this.battery = Math.max(5, this.battery - 0.02);
        this.checkAbort(mission);
        await sleep(200);
      }
      this.pose.x = target.x;
      this.pose.y = target.y;
    }
  }

  async run(mission) {
    const steps = mission.plan.steps;
    const seen = new Map(); // place → simulated shelf slots
    for (const step of steps) {
      if (step.status === 'done') continue;
      this.fleet.stepEvent(this.id, mission.id, { stepIndex: step.index, status: 'started', pose: this.pose, message: `${step.label}…` });
      const place = this.map.places.get(step.target);
      let result;
      let message = `${step.label} ✓`;

      if (step.action === 'goto') {
        await this.drive(mission, step.waypoints ?? []);
        if (place?.kind === 'shelf') this.pose.heading = 0;
        message = `Arrived at ${place?.label ?? step.target}${step.distanceM ? ` (${step.distanceM} m)` : ''}`;
      } else if (step.action === 'photo') {
        await this.wait(mission, 1500);
        const when = new Date().toISOString().replace('T', ' ').slice(0, 19) + 'Z';
        const caption = step.note ? `${place.label} · ${step.note}` : `${place.label}`;
        let svg;
        if (place.kind === 'shelf') {
          const slots = simulateShelf(`${mission.id}:${step.target}`);
          seen.set(step.target, slots);
          svg = shelfFrame({ slots, robotName: this.name, placeLabel: place.label, caption, when });
        } else {
          const item = steps.find((s) => s.action === 'place' && s.target === step.target)?.item;
          svg = sceneFrame({ robotName: this.name, placeLabel: place.label, caption, when, item: step.note?.startsWith('proof') ? item : null });
        }
        this.fleet.addEvidence(this.id, mission.id, { buffer: Buffer.from(svg), mediaType: 'image/svg+xml', stepIndex: step.index, caption });
        message = `Photo captured at ${place.label}`;
      } else if (step.action === 'inspect') {
        await this.wait(mission, 2000);
        const slots = seen.get(step.target) ?? simulateShelf(`${mission.id}:${step.target}`);
        result = shelfFinding(slots, step.query);
        message = `${place.label}: ${result.summary}`;
      } else if (step.action === 'pick' || step.action === 'place') {
        await this.wait(mission, 2500);
        message = step.action === 'pick' ? `Picked up ${step.item}` : `Placed ${step.item} at ${place.label}`;
      } else {
        await this.wait(mission, 1000);
      }

      this.fleet.stepEvent(this.id, mission.id, { stepIndex: step.index, status: 'done', pose: this.pose, message, result });
    }
    this.fleet.complete(this.id, mission.id, { result: 'success' });
  }
}
