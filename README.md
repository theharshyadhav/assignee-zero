# Assignee Zero

**Assign a Jira work item to a robot. It does the job on the floor and reports back with proof.**

Assignee Zero is an Atlassian Forge app for Codegeist 2026. It registers a physical robot as a
Jira teammate: you pick it in the Assignee field like any colleague, it turns the work item into a
mission plan, drives there, photographs what it finds, inspects it, and writes the result back to
the work item, with photos attached and the ticket moved to Done.

```
"Inspect shelf B3 for damaged boxes"  →  🤖 drives to B3 → 📷 photo → 🔍 2 damaged cartons found
                                          → comment + photos on OPS-12 → OPS-12 moved to Done
```

No robot? The built-in simulator runs the exact same pipeline, so anyone can try it in Jira in two minutes.

![3D live floor: Zero finds two damaged cartons on shelf A3](docs/screenshots/3d-follow.png)

| 3D overview | 2D floor dashboard |
|---|---|
| ![](docs/screenshots/3d-overview.png) | ![](docs/screenshots/dashboard-live.png) |

| Plan preview | Live mission | Report |
|---|---|---|
| ![](docs/screenshots/panel-1-preview.png) | ![](docs/screenshots/panel-2-live.png) | ![](docs/screenshots/panel-3-report.png) |

## What's inside

| Piece | Folder | What it does |
|---|---|---|
| **Forge app** | `forge-app/` | `rovo:agentConnector` (the assignable robot), Rovo agent **Fleet Ops** with 5 actions, the same actions as **MCP tools** (`rovo:mcp`), a live **Robot mission** issue panel, and a **Teamwork Graph connector** that files every mission report against its work item. |
| **Zero Dispatch** | `dispatcher/` | Node service between Jira and robots: A2A 1.0 agent endpoint, Forge Invocation Token verification, mission planner, fleet scheduler, safety watchdogs, Jira write-back, built-in simulator, live 2D dashboard and **3D live floor** (`/3d.html`). |
| **Robot bridge** | `robot/` | Python program on the robot's laptop/Pi: pulls missions, drives the motors in short safe bursts, captures photos, runs on-robot tag detection, reports each step. |
| **Rover firmware** | `firmware/esp32_rover/` | ESP32 + L298N firmware with a dead-man timer: motors stop by themselves if commands stop arriving. |

## How it works

```
 Jira work item ──assign──▶ rovo:agentConnector ──A2A + FIT──▶ Zero Dispatch ◀──HTTPS pull── Robot bridge ──▶ motors / camera
      ▲                                                        │   planner · scheduler       (or built-in simulator)
      │                                                        │   watchdogs · evidence
      └──── comment + photos + transition ◀── Jira REST ◀──────┘
 Rovo chat ─▶ Fleet Ops agent ─▶ actions ─▶ invokeRemote ─▶ Zero Dispatch        MCP clients ─▶ rovo:mcp ─▶ same actions
 Issue panel (Custom UI) ─▶ resolver ─▶ invokeRemote            Scheduled sync ─▶ Teamwork Graph (mission reports ↔ work items)
```

Four ways to give the robot work, all ending in the same mission pipeline:
1. **Assign** the work item to *Assignee Zero* (or @mention it in a comment).
2. **Robot mission panel** on any work item: edit the instruction, preview the plan, press *Send robot*.
3. **Rovo chat** with *Fleet Ops*: "send a robot to check C4".
4. **MCP**: any MCP client (Claude, Cursor…) can call the fleet tools.

The robot understands: **inspect** ("Inspect shelf B3 for damaged boxes"), **transport** ("Move part #42 from A1 to station 2"),
**patrol** ("Patrol aisle C"), **go to** ("Go to station 3") and **dock**. Unclear tickets get a helpful reply instead of a guess.

## Safety

* Every motor command expires within 0.3 s (bridge) / 0.5 s (firmware). Losing Wi-Fi or the laptop stops the robot.
* *Stop robot* in the panel, `abort` in Rovo, or cancel in Jira reaches the robot in about a second (measured 0.4 s locally).
* **Emergency stop all** halts every mission on the site in one click; the Fleet Ops agent calls it without asking when someone says stop or danger.
* Missions time out, robots that go silent fail their mission, and low-battery robots don't take new work.
* Requests from Forge are verified (FIT, RS256, audience = your app). Robots authenticate with per-robot tokens compared in constant time. Data is isolated per Jira site. Forwarded Atlassian tokens are never written to disk.

## Quick start

* **Run it locally in 1 minute:** `cd dispatcher && npm install && INSECURE_DEV_AUTH=true npm start`, then open http://localhost:8787. See [docs/SETUP.md](docs/SETUP.md).
* **Put it in Jira:** [docs/SETUP.md](docs/SETUP.md) (deploy the dispatcher, `forge deploy`, `forge install`).
* **Build the robot:** [docs/HARDWARE.md](docs/HARDWARE.md).
* **Record the demo:** [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md). **Submit:** [docs/DEVPOST.md](docs/DEVPOST.md). **Plan to Dec 22:** [docs/BUILD_PLAN.md](docs/BUILD_PLAN.md).

## Tests

```bash
cd dispatcher && npm test     # 21 tests: planner, FIT auth, tenant isolation, robot protocol, abort, Jira write-back, A2A
cd forge-app && npm test      # ADF parsing, key validation, Teamwork Graph documents
```

## License

Code: MIT, see [LICENSE](LICENSE). 3D models: CC BY 4.0 by their authors, see [CREDITS.md](CREDITS.md).
