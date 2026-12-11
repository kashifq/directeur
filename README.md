# Directeur

Plan a bike ride and execute on Garmin Edge.

Your directeur sportif on the bike. It runs a ride plan on a Garmin Edge, with any planner as the source.

```
planners (terrain pacer, JS planner, hand-written)  ─▶  DP1 text file on GitHub Pages  ─▶  Connect IQ field
```

- [Planner](https://kashifq.github.io/directeur/plan/): load a route (GPX/FIT), see terrain, ceilings and projected prompts, place events
- [Simulator](https://kashifq.github.io/directeur/sim/): replay a ride through a plan and see what the Edge field would have shown
- `p/<code>/rider.yaml`, `current.yaml`: what you edit; `npm run build` compiles them to `rider.txt`, `current.txt` (DP1) for the Edge
- `spec/DP1.md`: the wire format; `spec/directeur.schema.json`: the YAML schema
- `engine/`: the reference engine the Connect IQ field must match (`npm test`)
- Next: the Connect IQ field.

Personal project, built for endurance and audax training toward North Cape 4000 (July 2027). Anyone is welcome to use it.
