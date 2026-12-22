# Devpost submission (copy, then edit in your own voice)

**Name:** Assignee Zero
**Tagline:** Assign a Jira work item to a robot. It does the job on the floor and reports back with proof.
**Category:** Apps for Specialized Industries (manufacturing, warehousing, logistics)
**Bonus prizes to enter:** Best Agents · Best app with Atlassian MCP · Best Teamwork Graph integration · Best Marketplace published app

## Inspiration

Jira can now assign work to AI agents, but every one of them works on screens: code, documents, tickets. In factories and
warehouses the work is physical: someone has to walk to a shelf, look, photograph it and write it up. That gap felt like
the most interesting thing to build: an agent whose work is **in the physical world**, with the same accountability as a human assignee.

## What it does

* **Assign a work item to the robot.** Assignee Zero appears in the Assignee field like a teammate. It reads the work item,
  turns it into a mission plan (inspect, move, patrol, go to, dock), and streams progress into the Jira agent panel.
* **It does the work and proves it.** The robot drives the route, photographs the target, runs an on-board check
  (damaged items, empty slots), and posts a report comment, attaches the photos and moves the item to Done.
* **Robot mission panel** on every work item: preview the plan before sending, watch a live mini-map, stop the robot, see the evidence.
* **Fleet Ops**, a Rovo agent: "What are the robots doing?", "What did the robot find today?", "Send a robot to check C4", "Stop!".
* **MCP tools:** the same fleet actions are available to any MCP client.
* **Teamwork Graph:** every mission report becomes a searchable document associated with its work item.
* **Simulator:** with no robot online, a simulated robot runs the identical pipeline, so judges can try everything.

## How we built it

* **Forge `rovo:agentConnector`** registers the robot as an assignable remote agent. Jira talks to our service over **A2A 1.0
  JSON-RPC**; we answer with a task, publish progress updates, artifacts (photos, report) and a terminal state, and support
  follow-up input and cancellation.
* **Zero Dispatch** (Node.js, Express, `@a2a-js/sdk`, `jose`): verifies every **Forge Invocation Token** against Atlassian's JWKS,
  isolates data per Jira site, plans missions deterministically from the work item text, schedules them across a fleet,
  runs safety watchdogs, stores evidence, and writes results back through the Jira REST API using Forge-forwarded tokens.
* **Rovo agent + 5 actions** (`get-fleet-status`, `get-mission-report`, `list-robot-capabilities`, `dispatch-robot-mission`,
  `abort-robot-mission`) implemented as Forge functions calling the dispatcher via **Forge Remote** (`invokeRemote`).
* **`rovo:mcp`** exposes those five actions as MCP tools.
* **Custom UI issue panel** with a live canvas map, plan preview and stop controls.
* **`graph:connector`** + `@forge/teamwork-graph`: a scheduled sync turns finished missions into `atlassian:document`
  objects with an `issueIdOrKeys` association to the work item.
* **Robot:** ESP32 + L298N rover firmware with a dead-man timer; a Python bridge that pulls missions over HTTPS (works behind
  NAT), drives in ≤0.3 s bursts, captures photos (webcam or phone) and detects damage/empty tags with OpenCV.

## Meeting the technology requirement

Assignee Zero is a Forge app (`forge-app/manifest.yml`) that integrates with **Jira** (agent connector, issue panel, REST
write-back), **Rovo** (agent, actions, MCP) and the **Teamwork Graph** (connector). All Atlassian-facing logic runs on Forge;
the external dispatcher is reached only through Forge Remote endpoints with verified Forge Invocation Tokens.

## Challenges we ran into

* Mapping a long-running physical task onto A2A's task lifecycle so Jira's polling and cancellation behave correctly.
* Making it safe: stops had to reach the robot in about a second, and a crash anywhere had to stop the motors.
* Letting judges experience a robot without having one, which is why the simulator runs the exact same code path as hardware.

## Accomplishments we're proud of

* A real robot that closes a real Jira ticket with photographic evidence.
* One mission pipeline behind four entry points: assignment, panel, Rovo chat and MCP.
* Measured stop latency of about 0.4 s from a Jira click to the robot halting (local test).

## What we learned

The A2A task model, Forge Remote and FIT verification, how Rovo decides between actions, Teamwork Graph object
modelling, and a lot about dead reckoning.

## What's next

Wheel encoders and AprilTag localisation, robot arms (same protocol, new driver), vision-model inspections,
fleet scheduling by battery and distance, and Jira Service Management triggers so a "spill in aisle 3" request dispatches a robot automatically.

## Built with

atlassian-forge · rovo · jira · teamwork-graph · mcp · a2a · node.js · express · python · opencv · esp32 · arduino

## Bonus prize notes

* **Best Agents:** `rovo:agent` *Fleet Ops* with reusable `action` modules, plus a `rovo:agentConnector` remote agent that is assignable to work items.
* **Best app with Atlassian MCP:** `rovo:mcp` module *Assignee Zero Fleet* exposing 5 tools.
* **Best Teamwork Graph integration:** `graph:connector` writing mission reports with `issueIdOrKeys` associations (see `forge-app/src/teamwork-graph.js`).
* **Best Marketplace published app:** submit for listing early; link the review ticket here.

## Installation link and judge instructions

1. Install: `<your forge install link>` (Developer console → your app → Distribution → share link).
2. Open any work item, set Assignee to **Assignee Zero** with summary `Inspect shelf B3 for damaged boxes`.
3. Watch the agent panel; open the **Robot mission** panel for the live map. With no hardware online the simulator does the work.
4. Try Rovo → **Fleet Ops** → "What did the robot find?"
5. Live floor view: `<dispatch-url>/?key=<key>`
