# Directeur

Plan a bike ride and execute on Garmin Edge.

Your directeur sportif on the bike. It runs a ride plan on a Garmin Edge, with any planner as the source.

```
planners (terrain pacer, JS planner, hand-written)  ─▶  DP1 text file on GitHub Pages  ─▶  Connect IQ field
```

- `spec/DP1.md`: the plan format
- `p/<code>/current.txt`: the plan the field loads for that code
- Next: a JS reference engine and a simulator that replays a ride FIT through a plan; then the Connect IQ field.

Personal project, built for endurance and audax training toward North Cape 4000 (July 2027). Anyone is welcome to use it.
