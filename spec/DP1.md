# DP1: Directeur Plan format, version 1 (draft)

A DP1 file is a plain-text ride plan that the Directeur Connect IQ field fetches and runs.
Planners of any kind write it: the YAML compiler (`engine/source.js`), a hand-written file, Claude.
The field only *executes* a plan. It never has to know how the plan was made.

The reference implementation is `engine/engine.js`. Where this document and the engine disagree, one of
them has a bug; the tests in `test/` pin the behaviour. Every value below can still change until the
first ride on the device.

## Transport

- Served as `text/plain` over HTTPS, at `<base>/p/<code>/rider.txt` (the rider file) and `<base>/p/<code>/current.txt` (today's plan).
- Should stay under about 8 KB on the Edge 1040 until the memory limits are measured. Not yet confirmed.
- UTF-8, `\n` line endings, one record per line.
- A line starting with `#` is a comment (a `#` elsewhere is ordinary text); blank lines are ignored.
- Unknown record types and unknown rule kinds are ignored with a warning, so newer plans still load.

## Records

| Record | Syntax | Meaning |
|---|---|---|
| Header | `DP1 <name...>` | Must be the first line. The field rejects any other version. |
| Anchor | `@ <time\|dist\|course> [len=<m>]` | What **bands** are positioned against (events carry their own unit). Default `time`. See *Time, ticks and positions*. |
| Params | `P key=value ...` | Rider model. See *Params*. Several `P` lines merge. |
| Band | `B <span> <lo> <hi> [flag [metric [label...]]]` | A target range over the next `<span>` metres (seconds when the anchor is `time`). See *Bands*. |
| Event | `E [d\|t]<at> <type> <text...>` | A one-off alert. See *Events*. |
| Supply | `F l <g/L> <ml> <count> <name...>` or `F s <g> <count> <name...>` | Something you carry to fuel with: a drink (carbs per litre, ml per bottle, bottles) or a food (carbs per piece, pieces). See `fuel`. |
| Rule | `R <kind> [key=value ...]` | Turns on a rule built into the field. See *Rules*. `R <kind> off=1` turns off a rule the rider file turns on. |
| End | `END [crc16-hex]` | Must be the last line, so a missing END means the fetch was cut off. The CRC-16/CCITT-FALSE of every byte before this line is optional: planners should add it, hand-written plans can leave it out (or write `0000`). |

## Time, ticks and positions

- The field runs once per second of **timer time**. Paused time (Auto Pause, a stopped timer) is not ticked.
  Tick `t` is the number of timer seconds so far; the first tick is `t = 1`.
  The simulator feeds one sample per recorded second. It fills gaps of up to 10 s and drops longer ones.
- **Time position** = `t`.
- **Distance position** = elapsed distance in metres (Activity `elapsedDistance`).
- **Course position**: with a course loaded, metres along the course = course length − `distanceToDestination`.
  The course length is `len=` from the anchor if given. Otherwise it is `distanceToDestination` at the first tick
  plus the elapsed distance at that tick. With no course loaded, course position falls back to elapsed distance.
  The simulator always uses elapsed distance.

## Bands

- Bands are a sequence. Each band starts where the previous one ended; the first starts at 0. A gap is a free band, `B <span> 0 0 f`.
- A band covers the positions `from < pos ≤ to`, so it starts on the first tick past `from`.
- `flag`: `s`teady, `c`limb, `h`ard, `r`ecover, `f`ree (free = no target). Default `s`.
- `metric`: `w` (watts, the default), `hr` (bpm) or `pcp` (% of `ftp`, or of `cp` if there's no `ftp`). With neither set, a `pcp` band has no value and never alerts.
- **Inside a band, the band is the instruction.** Terrain ceilings and the VI surge ceiling stand down (no ceiling shown, no ceiling or "Ease off" alerts) until the band ends. Caps (`cap`) and HTFU still apply.
- `label`: the rest of the line. `flag` and `metric` must be written out before it. Shown when you reach the band.
- **What the field does in a band** (the settings are in the `band` rule below):
  - **On entering:** an alert titled with the label (or the flag's name), for example "150–160 W for 2.3 km" (minutes for time bands).
  - **On screen:** the band, the distance or time left, and whether to ease off or lift.
  - **What it measures:** the 30-sample power average (see *Averages*), or the current HR for `hr` bands.
  - **"Above"** when that value is more than `tol` (watts) or `tolx` (hr, % FTP) over `hi` for `sustain` ticks in a row. Never while gear-limited.
  - **"Below"** likewise under `lo`. Never while HTFU is showing, and not downhill if `desc=1`.
  - **Quiet start:** no out-of-band alerts in the first `settle` seconds after entering.
  - **Alert timing:** the first alert on each side comes at most every `hicool` / `locool` s. While still out, reminders come every `hirepeat` / `lorepeat` s. Coming back into the band re-arms the first-alert timing.
  - **Next band:** the next non-free band ahead is shown ("NEXT BAND · in 1.2 km").
- A rider file's bands are used only when the plan has none. The anchor goes with whichever bands are used.

## Events

- `E d38200 S Café` fires when the course position reaches 38 200 m; `E t6300 E Gel` fires when `t` reaches 6300.
  A bare number (`E 6300 ...`) uses the plan's anchor: `t` for `time`, `d` otherwise.
- Fires once, on the first tick where the position is ≥ `at`.
- `type`: `T` note, `E` eat, `D` drink, `C` control, `S` shop, `X` caution (bad road, junction, descent: a red alert).
- The field shows the soonest pending event. To compare distance and time events, it converts distance using the average speed so far (6 m/s during the first minute).
- Events from the rider file and the plan are both used.

## Params

| Key | Meaning |
|---|---|
| `ftp` | FTP, W. Used for `pcp` bands and as a limit on the VI surge ceiling the field shows. |
| `cp`, `wp` | Critical power (W) and W′ (J). `cp` stands in for `ftp` if there's no `ftp`. |
| `lt1`, `hrmax`, `kg` | LT1 (W), max HR, weight (kg). `kg` is for planners (the virtual ride); the field doesn't use it. |
| `ring`, `cog` | Lowest gear: chainring and cog teeth. With both set, the field can tell when you are gear-limited. |
| `wheel` | Wheel circumference, mm. Default 2155. |
| `minrpm` | Minimum cadence you'd ride at, rpm. Default 60. |

**Gear-limited** means all of these hold on a tick:
- cadence > 20 rpm and speed > 0.5 m/s;
- metres per crank turn (speed ÷ (cadence/60)) ≤ 1.06 × the lowest gear's (`ring`/`cog` × `wheel`);
- cadence ≤ `minrpm` + 5.

It stays set for 10 s after the last such tick, to cover the lag of the 30-sample average. While gear-limited, the field never tells you to go easier.

## Averages and measurements

- **Power samples**: one per tick that has a power reading. Ticks without one (dropouts) are not samples. They are left out of AP, NP, VI and the averages, which run over the last N **samples**, not the last N seconds.
- **AP** = mean of the samples. **NP** = (mean of the 4th power of the 30-sample rolling mean, from the 30th sample on)^¼. **VI** = NP / AP.
- **Speed** = (distance now − distance 2 ticks ago) / 2. **Deceleration** = (the same speed 3 ticks earlier − speed now) / 3, once 7 ticks are known.
- **Grade** = rise over run across the last `gwin` metres (30 m by default) for descents and HTFU, and across the last 100 m for climb detection. It is 0 until at least a third of the window has been ridden.
- **kJ** accumulate each sample's watts / 1000.

## Rules (v1)

Every key is optional; the default is shown. A rule is on when an `R` line names it (and doesn't set `off=1`).
The rider file and the plan merge key by key, and the plan wins.

### `vi`: actionable variability and HTFU

`max=1.2 win=1200 spike=30 warm=600 cool=60 coast=10 desc=-2 gwin=30 stop=1.5 slow=4.2 brake=0.35 nudge=8 nudgecool=120`

- **Actionable samples:** samples where you're moving (speed ≥ `stop` m/s) and not coasting downhill (power < `coast` W on a grade ≤ `desc` %). Descents and stops never count against you.
- **Ride VI:** the field shows the ride's actionable VI (NP/AP over the actionable samples).
- **Surge ceiling** (once there are `warm` actionable samples): the highest steady power for the next `spike` seconds that keeps the VI of the last `win` actionable samples at or below `max`.
  - Shown only when it's at or below the lowest of `cap w`, the terrain ceiling and `ftp`.
  - When even riding steady can't bring the window under `max`, no ceiling is shown (the field never says "push harder").
- **"Ease off"** when the 30-sample average is over the surge ceiling, at most every `cool` s. Not while gear-limited.
- **HTFU:** "HTFU!" after `nudge` ticks in a row of coasting, at most every `nudgecool` s. A tick counts only when you are:
  - moving;
  - not downhill;
  - not braking (deceleration ≤ `brake` m/s²);
  - going at least `slow` m/s.

  The number shown is how many HTFU alerts there have been so far this ride.

### `ceil`: terrain ceilings

`flat climb long pitch` (W, no defaults) `grade=2 longs=300 pitchg=8 pitchs=120 avg=30 tol=5 cool=60 repeat=180`

- **Climb** starts when the 100 m grade ≥ `grade` %. It ends after 15 ticks in a row below `grade` − 1 %.
- **Terrain kind:** off a climb it is `flat`. On a climb it is, in order:
  - `pitch` for the first `pitchs` ticks at a 30 m grade ≥ `pitchg` % (if `pitch` is set);
  - `long` once the climb has lasted `longs` s (if `long` is set);
  - otherwise `climb`.
- **Which ceiling applies:** `flat` → `flat`; `climb` → `climb`; `long` → `long`, else `climb`; `pitch` → `pitch`, else `climb`. A kind with no value has no ceiling.
- **Over** means the `avg`-sample average > the ceiling, and not gear-limited.
  - The screen shows over as soon as you are over; the alert needs > ceiling + `tol`.
  - The first alert comes at most every `cool` s. While still over, reminders come every `repeat` s.
  - Getting back to or under the ceiling re-arms the first-alert timing.

### `cap`: hard caps

`w hr` (no defaults) `avg=10 cool=60`

- "Over w W" when the `avg`-sample power average > `w`. "HR over hr" when the average of the last `avg` HR readings > `hr`. Each at most every `cool` s.

### `fuel`: carbs

`g=30 kj s gulps=6 gulp=20 ack=lap remind=300 holdg=5 holdw=90 holdmax=600`

The target is `g` grams per `kj` kJ of work (or, if `kj` isn't set, per `s` ticks). During a power dropout, kJ are estimated from the average of the last 600 samples.

**Not while you're busy.** Prompts, reminders and "Out of carbs" are held while the 30-sample grade is ≥ `holdg` % up or down, or the 30-sample power is over `holdw` % of `ftp`. They go out once you've been clear of both for 15 s, or after waiting `holdmax` s whatever the terrain.

**LAP means "yes".** With `ack=lap` (the default), a prompt stays due until you press LAP, which logs it. Until then there's a reminder every `remind` s ("Overdue n min"). LAP with nothing due does nothing. With `ack=none`, every prompt is counted as taken straight away.

**With supplies (`F` records): one carb balance.**
- **Behind** = target so far (`g`/`kj` × kJ ridden) − carbs logged.
- **Next dose** comes from the supply with the most carbs left. Bottles of the same drink are pooled.
  - A drink dose is `gulps` gulps (no more than is left), giving `gulps` × `gulp` × g/L / 1000 g. Prompt: "Drink carbs · 6 gulps · 16 g". So `gulps` sets how often you're prompted; the target sets the total.
  - A food dose is one piece. Prompt: "Eat Dates · 20 g".
- **When:** the prompt comes once behind ≥ 0.8 × the next dose.
- **Logging:** a dose logged with LAP is taken off what's left.
- **Out of carbs:** when nothing is left and behind ≥ 15 g, one alert "Out of carbs · n g behind".
- **Between prompts** the field shows the next dose, kJ (or time) to it, an ETA from the last 600 samples' average (once there are 120), and the carbs left.
- A plan's supplies replace the rider file's. With no supplies anywhere, the field falls back to chunks.

**Without supplies: chunks.** A prompt "Eat g g" every `kj` kJ (or every `s` ticks) since the last one was logged.

### `drink`: fluids

`s=1200`: a plain-water prompt every `s` ticks. Optional; carbs in a drink belong in `fuel` supplies.

### `band`: how firmly bands are enforced

`tol=5 tolx=2 settle=30 sustain=15 hicool=60 hirepeat=180 locool=120 lorepeat=300 desc=1`

Always on when the plan has bands; an `R band` line only changes the defaults. See *Bands*.

Planned for later: `fade` (ceilings lowered as kJ build up), `wbal` (rescale bands to W′ balance), `drift` (HR versus power decoupling), `buffer` (audax control time buffer).

## Example

```
DP1 Saturday endurance 160 km
@ course
P ftp=190 lt1=140 ring=30 cog=34 wheel=2155 minrpm=60
R ceil flat=145 climb=160 long=155 pitch=175
R vi max=1.2
R fuel g=30 kj=180 gulps=6 gulp=20
F l 130 1000 2 Carb mix
F s 20 4 Dates
B 72800 0 0 f
B 7200 150 160 c w Sally Gap
E t5400 T Check bottles
E d61200 S Café, Roundwood
END 0000
```
