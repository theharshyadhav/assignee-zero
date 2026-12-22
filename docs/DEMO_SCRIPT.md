# Demo video script (4:30, under the 5:00 limit)

Record the screen in 1080p, and the robot with a phone on a tripod. Cut between them. Speak slowly; captions help judges.

| Time | Shot | Say |
|---|---|---|
| 0:00–0:20 | Phone shot: a messy "warehouse" floor, a box with a red tag | "Jira can assign work to people and now to AI agents. But most work in factories and warehouses isn't on a screen. It's on the floor." |
| 0:20–0:35 | Title card: **Assignee Zero** | "Assignee Zero puts a physical robot in your Jira team. Same Assignee field, same accountability." |
| 0:35–1:10 | Jira: create `OPS-12 Inspect shelf B3 for damaged boxes`, set **Assignee → Assignee Zero** | "I assign the work item like I would to a colleague. The robot reads it, plans the mission and tells me what it will do." Show the agent panel with the numbered plan. |
| 1:10–2:00 | Split screen: real robot on the floor + **3D live floor** (`/3d.html`, Auto camera) + Robot mission panel | "It's driving down the corridor to B3. Every step streams back into Jira." Point at the step list updating. |
| 2:00–2:30 | Robot stops at B3, photo appears in the panel | "At the shelf it takes a photo and checks it on-board: two damage tags." |
| 2:30–3:00 | Jira: comment with findings, attached photos, status **Done** | "Back in Jira: a report, the evidence attached, the ticket closed. A full audit trail, without anyone walking over there." |
| 3:00–3:30 | Rovo chat → **Fleet Ops**: "What did the robot find today?" then "Send a robot to patrol aisle C", then "stop!" | "Managers just ask. Fleet Ops answers from live data, dispatches missions after confirming, and stops robots instantly when you say stop." |
| 3:20–3:30 | 3D live floor, **Overview** camera: the whole warehouse, the red ⚠ marker on the damaged box | "Operations sees the whole floor live: where every robot is and everything it found." |
| 3:30–3:50 | Rovo Search: "robot mission B3" shows the Teamwork Graph document linked to OPS-12 | "Every mission report goes into the Teamwork Graph, linked to its work item, so the whole company can search what the robots saw." |
| 3:50–4:05 | Claude/Cursor calling the MCP tool `get-fleet-status` | "The same fleet tools are exposed over MCP, so any AI client can work with your robots." |
| 4:05–4:20 | Architecture slide (README diagram) | "Forge agent connector over A2A, Rovo actions, MCP, a Custom UI panel and a Teamwork Graph connector. Verified Forge tokens, per-site isolation, and a dead-man stop on the hardware." |
| 4:20–4:30 | Robot back at the dock | "Assignee Zero: work items that move atoms, not just tickets." |

## Checklist before recording

- [ ] Dispatcher awake (`/healthz`); 3D view open at `/3d.html?key=…` in a full-screen browser window (F11). Use Auto camera while recording; switch to Overview for the wide shot.
- [ ] Real robot online (dashboard shows it, the SIMULATOR badge is gone), battery charged, starting at the dock facing right.
- [ ] Red tags on two boxes at B3 so the finding is "issue".
- [ ] Work item text exactly: `Inspect shelf B3 for damaged boxes`.
- [ ] Teamwork Graph connection connected and synced (wait 5 minutes after a mission or reconnect to force ingestion).
- [ ] Backup take recorded with the simulator in case the hardware misbehaves. Label it "simulator" honestly if you use it.
- [ ] Upload to YouTube as **Public**.
