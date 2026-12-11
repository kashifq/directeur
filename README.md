# Directeur

Plan a bike ride and execute on Garmin Edge.

Your directeur sportif on the bike. It runs a ride plan on a Garmin Edge, with any planner as the source.

```
planners (terrain pacer, JS planner, hand-written)  ─▶  DP1 text file on GitHub Pages  ─▶  Connect IQ field
```

- [Directeur](https://kashifq.github.io/directeur/app/): one plan, two modes, same Edge screen
  - **Route plan**: load a route (GPX/FIT), see terrain, ceilings and projected prompts; click to place events, drag to place power bands
  - **Replay a ride**: run a ride you've done (FIT) through the plan and see what the field would have shown
- `p/<code>/rider.yaml`, `current.yaml`: what you edit; `npm run build` compiles them to `rider.txt`, `current.txt` (DP1) for the Edge
- `spec/DP1.md`: the wire format; `spec/directeur.schema.json`: the YAML schema
- `engine/`: the reference engine the Connect IQ field must match (`npm test`)
- Next: the Connect IQ field.

Personal project, built for endurance and audax training toward North Cape 4000 (July 2027). Anyone is welcome to use it.
