# Tonight

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

Tonight is the console of the night and the screen the application opens on: the one place that answers how the night is going, at the desk or on a phone across the room.
It is a destination of the navigation rail (`web/src/tonight/`), and it shows one of five states, decided from what the tab already mirrors (`tonightView` of `web/src/tonight/tonight.ts`): the console of a Sequencer run going on, the same console for a night run by hand, the first light checklist while the profile lacks something, the outcome of the run that just ended, or what tonight offers.

## Purpose

During a night the operator comes back to the screen again and again to read the same few things: what runs, the latest frame and how sharp it is against the rest of the night, whether guiding holds, and what comes next.
Those readings belong to many features, each with a screen of its own; Tonight gathers them at a size read from a distance, so watching a night never means opening the Sequencer, a camera tab, and Equipment in turn.
For a new profile it is also where the first night starts, since it says what stands between the profile and its first frame.

## Relations

- **A Sequencer run:** the run of the [Sequencer](sequencer.md) it follows, with its target, the blocks of that target, its step, what it expects next, its counts, and its log, and the night of its plan on the shared night band; when several runs go on, the one followed is part of the URL.
- **The night console:** the saved frames of the camera from [Capture Frames](capture-frames.md), their measurements from [Frame Metrics](frame-metrics.md), each reading against the median of the night, the session of the guide camera from [Guiding](guiding.md), and the focus of the [Auto Focus](auto-focus.md) runs over the temperature.
- **A night by hand:** the running operations of the profile's connections ([Operation Lifecycle Rules](operation-lifecycle-rules.md)) and the [Live Stacking](live-stacking.md) sessions, read for the cameras and the focuser of the Equipment Setup.
- **Conditions:** [Safety](safety.md) while it arms the observatory of the setup, and the weather station of the setup.
- **Before a night:** the night in progress or the coming one of the active site and its forecast from [Astro Weather](astro-weather.md), drawn on the shared night band with the Moon and read in the profile's weather mode; the site, the connections, and the devices of the roles of the active profile ([Equipment Identity](equipment-identity.md)); and the plans of the Sequencer with what a run of each would do tonight.
- **Handoffs:** every part opens the screen that owns it: the Sequencer, the camera tab in Capture, Capture itself for a night by hand, Equipment, the Night Report, and the weather of Planner.
- **The shell:** the pill of the runs in the status bar opens it, and the rail marks it while a run or an operation goes on ([UI Structure](ui-and-layout.md)).
- **Persistence:** none: it keeps no state, and nothing of it is stored.

## Rules and Limitations

- **Views only:** every part is a read-only view of a feature another screen owns ([Workspace Responsibility Matrix](workspace-responsibility-matrix.md)). It edits nothing and starts nothing.
- **Two commands, both the status bar's:** the Stop of the run it follows and the Abort of a running operation, each the same request as from its owner and from the status bar.
- **Only what the tab mirrors:** it reads the stores of the tab. It asks only for what a tab opened on Tonight has not read yet, each through the mirror of the feature that owns it: the plan and the windows of the run or plans it shows, through the Sequencer's, and the current night and the forecast of the site, through Astro Weather's, which the Weather tab then finds read.
- **One reading of the night:** the outlook before a night is the one the Weather tab shows, in the same mode, so the two never disagree; without a forecast it says so, while the night and the Moon, computed from the site alone, still show.
- **What runs decides the state:** a run before a night by hand, then what the profile lacks, then a run that ended in the last twelve hours, else the night to come.
- **Absence is absence:** a reading without a measurement shows a dash, a chart with nothing to draw is left out, and a run without a guide camera shows no guiding error.
- **A night by hand has no start:** its console reads the frames and measurements of the last twelve hours, since nothing says when it began.
- **Not a status surface:** it lists no device and raises no alarm; the status bar stays the only global status.
