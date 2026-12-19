# UI Structure

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

The structure a new screen fits into, so it lands in the existing shell without a layout system of its own.
Where each feature lives is the [Workspace Responsibility Matrix](workspace-responsibility-matrix.md).

## Shell

- The shell (`web/src/shell/ApplicationShell.tsx`) is always mounted while navigating: the top bar, the navigation rail, the workspace or page of the route, and the status bar.
- Only the workspace or page of the route is swapped on navigation, and a render error inside it is caught in its place (`WorkspaceErrorBoundary`), so the rest of the shell, the Abort of running operations above all, stays usable.
- The navigation rail lists the workspaces (`WORKSPACES`) and the About page; pages opened from the Management menu or the top bar are not listed.
- Connections, Equipment Setup, and Profiles are modals of the shell, not routes.
- The observing site menu of the top bar is the one place that shows the active site; no workspace or tool repeats it.
- The screen wake lock toggle of the top bar (`web/src/shell/wakelock.ts`) keeps the screen of this browser awake, a choice kept by the browser rather than the profile; unlike an unavailable action it is left out, not disabled, where the browser has no Screen Wake Lock API, as over plain HTTP.
- The red night mode toggle of the top bar (`web/src/shell/nightmode.ts`) draws the chrome of this browser in a deep red copy of every colour token, a choice kept by the browser rather than the profile. Images, survey previews, observatory video, and thumbnails are never tinted, only dimmed by a viewer brightness limit of the browser, which changes the display and never the data, the stretch, or the histogram; drawings with fixed neutral colours, such as the world map, are mapped to red by their luminance. The canvases that read the tokens (the Sky, the framings, the orbits) read them again when the mode changes, and the Sky draws its stars without their B-V colours meanwhile. A colour outside the tokens is refused by a test, so a state is still told by its words.
- The command palette of the top bar (`web/src/shell/CommandPalette.tsx`, also Ctrl+K or ⌘K) finds a workspace, a page, a tool of Tools with its readiness word, a settings section, an image tool, a camera tool of an open camera tab, or a sky object of the local catalog, and only goes there: no entry starts, stops, or changes an operation, as selecting a workspace or a tool never does. Its last picks are kept per browser.
- The UI is installable as a web app: `app/src/server.ts` generates its manifest, named by `--name` or `APP_NAME`, and serves the icons it names, and `web/src/main.tsx` links it, since Bun's HTML bundler fails on a link in `index.html` to a path only a server route answers. Servers under different names install as different apps. Browsers offer the installation only in a secure context, so not over plain HTTP from another machine.
- The status bar is the only global status surface: the devices of the active profile's roles, whatever connection each is on, every running operation that holds a device of any of its connections, each with the Abort that sends the one command that interrupts it, the same as the page that started it (see [Operation Lifecycle Rules](operation-lifecycle-rules.md)), and the [Live Stacking](live-stacking.md) sessions of those connections, which hold no device, the warnings of their equipment, such as a mount reporting another site than the profile's, and the selection of the [Sky Map](sky-map.md), with its actions.
- Closing a panel or navigating away never stops a session or an operation; only an explicit interruption does.

## Workspace Frame

- Every workspace and every tool view is framed by `WorkspaceLayout` (`web/src/shell/WorkspaceLayout.tsx`): optional tabs spanning the workspace, a header with the title, the context controls, the workspace actions, and the panel toggle, then the content beside the contextual panel.
- The buttons a workspace or tool puts in its header are its workspace actions (the `actions` of `WorkspaceLayout`), never a toolbar strip inside the content. On a phone held upright they move into the header's More actions menu, so the header keeps one line, unless the workspace marks them compact (icon buttons or a filter that already fit there).
- The contextual panel is the column of the current context, docked on wide screens and a drawer otherwise; a workspace whose content is a live view its controls change (such as the Orbital Mechanics Explorer's scene, or the Images viewer, whatever its tool) asks for a sheet under that content instead of a drawer over it, so both stay in sight on a phone. It holds no operational state, so collapsing or replacing it never stops what its controls started.
- The panel shows one content at a time: Images the panel of the selected tool, Sky the selected panel view, a workspace with filters its filters or its context. Choosing a tool or a view opens the panel, drawer or sheet included, so what was chosen is always in sight; an Images tool chosen from another page, such as Mount Nudge from Equipment Control, opens it too.
- A workspace whose own controls show the panel holds its visibility with `useWorkspacePanel`, so a control that needs the panel opens it in either form.
- The filters and search fields of a workspace or tool are in the contextual panel, never above its content, so a small screen keeps its room for the results: the header's Filters button (the `filters` of `WorkspaceLayout`), which never goes into the More actions menu, shows them in place of the panel's context and shows the context again, as the Sky's Display does. The command that runs the search, such as Search, Find, or Compute, is an action of the panel's header; a search that runs closes the drawer so its results own the screen, and choosing a result shows its context. A search field that selects a single subject, such as the Sky's or Artificial Satellites', stays in the content's toolbar.
- The actions on the subject of a contextual panel (running and stopping its operation, handoffs that open another tool or the Sky on it, and toggles on it) are icon buttons on a row of the panel's header under its title (`PanelActions`, `web/src/shell/PanelActions.tsx`), never text buttons in a section that scrolls away; the content declares them wherever it builds them. The main commands, such as running the panel's operation and stopping it, or its search, go beside the title instead when its line has room for all of them without cutting the title short. The row keeps the others in their order of priority, the main commands always shown, and lists those it has no room for in its More menu; it is left out when nothing is left for it. A status of the subject, or a control of the tool rather than an action on its subject, such as hiding the overlay of an Images tool, goes beside the title instead. What fixes a section's own state, navigates its content, or acts on one row of a list stays in that section. Outside a panel, as in the status bar, the same actions are drawn in place.
- An action's icon says what it does: play runs, stop ends gracefully, abort stops at once and discards, pause pauses, the magnifier searches, and a handoff shows the icon of the tool it opens. A badge, a second icon drawn small in the corner (`badge` of `Icon`), tells apart actions that share an icon: on the Sky, the instant its clock is set to (an event's instant, the transit, the best window, a maximum), none when the clock is kept; on the mount, a slew or a stop; on the Observing Planner, an addition. Two actions of one row never share an icon and a badge.
- A contextual panel holds collapsible sections only, at its top level, each keyed by a namespaced id that keeps its expanded state; it never nests a disclosure inside a section, except the list of frame groups of the Flat and Dark Library Wizards, whose rows open into the fields of one group so a long plan stays readable, and a filters view may open with the notices of its search, such as why it did not run; `EmptyState` replaces a whole panel that has nothing to show.
- Pages (Equipment Control, Settings) use a list and a detail area instead of a contextual panel.

## Availability

- Requirements are judged from the roles of the equipment setup and the state of their devices (see [Device Resource Matrix](device-resource-matrix.md)).
- Unavailable actions stay visible and disabled, with the reason as their tooltip.
- A panel that needs equipment says what to set up and offers Equipment Setup, never another connected device.
- Values shown are those the server reports; inputs hold pending values until an explicit action applies them.
- Status is always text, colour only reinforces it, and absence is shown as absence.

## Shared Building Blocks

- Shared primitives live in `web/src/ui/`; a new screen composes them, and a new primitive is added there only when two features need it.
- Values are written by the semantic formatters of `web/src/format.ts`, one per quantity, and instants read in the display zone of the active site.
- Every pixel image is shown by `ImageViewer` (`web/src/viewer/`) with overlays in image coordinates (see [Shared Image](shared-image.md) and [Overlays](overlay.md)).
