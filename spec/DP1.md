# DP1: Directeur Plan format, version 1 (draft)

A DP1 file is a plain-text ride plan that the Directeur Connect IQ field fetches and runs.
Planners of any kind write it: the terrain pacer, the JS planner, a hand-written file, Claude.
The field only *executes* a plan. It never has to know how the plan was made.

Status: **draft**. Every field below can still change until the first ride on the device.

## Transport

- Served as `text/plain` over HTTPS, at `<base>/p/<code>/current.txt`
- Should stay under about 8 KB on the Edge 1040 until the memory limits are measured. Not yet confirmed.
- UTF-8, `\n` line endings, one record per line
- A line starting with `#` is a comment (a `#` elsewhere is ordinary text); blank lines are ignored

## Records

| Record | Syntax | Meaning |
|---|---|---|
| Header | `DP1 <name...>` | Must be the first line. The field rejects any other version. |
| Anchor | `@ <course\|dist\|time> [len=<m>]` | What bands are positioned against: course distance (from `distanceToDestination`), elapsed distance, or elapsed time in seconds. |
| Params | `P key=value ...` | Rider model used by the rules: `cp`, `wp` (W′ in J), `hrmax`, `lt1`, and so on. |
| Band | `B <span> <lo> <hi> [flag] [metric] [label...]` | Target range over the next `<span>` metres (or seconds when the anchor is time). Each band starts where the previous one ended; a gap is a free band (`B <span> 0 0 f`). `metric` is `w` (the default), `hr` or `pcp` (% FTP). `flag` is one of `s`teady, `c`limb, `h`ard, `r`ecover, `f`ree. A label (needs flag and metric written out) is announced when you reach the band. The field shows the band, the next band coming up, and alerts when 30 s power is above or below it (5 W leeway; not when gear-limited). |
| Event | `E <d\|t><at> <type> <text...>` | One-off alert. Each event has its own position: `d38200` = metres along the course (elapsed distance if no course is loaded), `t6300` = seconds of moving time. A bare number follows the plan's anchor. `type` is one of `T`ext, `E`at, `D`rink, `C`ontrol, `W`ater/shop. |
| Rule | `R <kind> key=value ...` | Turns on a rule built into the field, with these parameters. See below. |
| End | `END [crc16-hex]` | Must be the last line, so a missing END means the fetch was cut off. The CRC-16/CCITT-FALSE checksum of every byte before this line is optional: planners should add it, hand-written plans can leave it out (or write `0000`). |

## Rules (v1)

| Kind | Parameters | Behaviour |
|---|---|---|
| `vi` | `max=1.2` `win=1200` (s) `spike=30` (s) `warm=600` (s) `cool=60` (s) `coast=10` (W) `desc=-2` (%) `stop=1.5` (m/s) `nudge=8` (s) `nudgecool=120` (s) | Works on the **actionable VI**: NP/AP over seconds where you are moving (speed ≥ `stop`) and not coasting downhill (power < `coast` on a grade ≤ `desc`, measured over the last 100 m). Descents and stops never count against you. Shows that VI for the ride. Works out the live **surge ceiling**: the highest `spike`-second power that keeps the rolling `win` VI at or below `max`, and alerts "Ease off" when you are over it (every `cool` seconds at most). **HTFU**: coasting for `nudge` seconds while moving and not downhill alerts "HTFU!" (every `nudgecool` seconds at most). |
| `cap` | `w=<W>` and/or `hr=<bpm>` | A hard ceiling with an alert. |
| `fuel` | `g=<grams>` `kj=<kJ>` or `s=<sec>` `ack=lap` | Carb prompt every `kj` kilojoules (or every `s` seconds). With `ack=lap`, pressing lap logs "ate" and resets the counter. |
| `drink` | `s=<sec>` | Fluid prompt on a timer. |

Planned for later: `fade` (ceiling lowered as kJ build up), `wbal` (rescale bands to W′ balance), `drift` (HR versus power decoupling), `buffer` (audax control time buffer).

## Example

```
DP1 Saturday endurance 160 km
@ time
P cp=285 lt1=200
R vi max=1.2 win=1200 spike=30
R cap hr=150
R fuel g=30 kj=550 ack=lap
R drink s=1200
E 5400 T Check bottles, top up at next shop
END 0000
```
