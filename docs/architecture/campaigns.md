# Campaigns

Part of the [architecture](../ARCHITECTURE.md) of Nebulosa.

A campaign is a field of the sky an operator accumulates integration on over as many nights as it takes: its center and an optional orientation, the camera that images it, the optics its field is computed from, and goals of accepted hours per filter. It answers how much a field has, through which filters, over which nights, and at what pace.

It is `CampaignService` and `CampaignStore` (`api/src/campaigns.ts`), with the pure membership rule in `api/src/campaigns.match.ts`. In the web, it is the Campaigns tab of Darkroom (`web/src/tools/campaigns/`) over the mirror of `web/src/campaigns/campaigns.ts`.

## Purpose

An imaging project of a faint object spans weeks or seasons, across sessions, plans, and tools. Without campaigns the operator adds up the frames of each night by hand from file names and folders, and cannot tell which frames are the same field once object names, plans, or folders differ. A campaign makes the field itself the identity, so every frame aimed at it counts, whatever took it.

## Relations

- **What it reads:** the saved LIGHT frames of the captures of its camera, with the aim, optics, exposure, and filter their capture recorded and what [Frame Metrics](frame-metrics.md) measured, from [Capture Frames](capture-frames.md), by the [equipment](equipment-identity.md) of the camera. It follows the registry's events, so a frame written, measured, or deleted changes the totals at once.
- **Equipment:** the camera of a campaign is an equipment; a merge moves the campaign to the equipment kept, and a deletion leaves it without a camera. The editor offers the slots of the Equipment Setup's filter wheel, beside the filters the campaign's frames recorded, as the filters of its goals, so a goal is named as its frames will record it.
- **Nights:** a night is named by the evening it started on in the zone the request gives, the convention of the `{night}` token of the file names ([Observing Sites and Time Zones](observing-sites-and-time-zones.md)).
- **Camera Acquisition:** the Main Camera's form names a campaign of its camera as the Aim of its LIGHT frames, a per-camera form value; its Center hands the campaign's center and orientation over to [Target Centering](target-centering.md).
- **Planner:** the Discover table of the [Observing Planner](observing-planner.md) tells which campaigns of the setup's Main Camera a catalog target would count toward, with what each has of its goals, and opens the campaign; a target that moves matches none.
- **Sequencer:** the plan editor and the progress of the [Sequencer](sequencer.md) tell which campaigns each target's frames would count toward through the setup's Main Camera and main optics; the editor adds a target from a campaign, with a block per goal for what it still lacks, and creates a campaign from a target.
- **Image Stacking:** a campaign is linked to one project of [Image Stacking](image-stacking.md), created the first time its nights are stacked; stacking imports the files of its accepted frames of the nights chosen that the project lacks, through the import review of Image Stacking, and the progress tells the nights not in the project yet.
- **Notifications:** a goal the accepted frames meet becomes an info [Notification](notifications.md) that opens the campaign.
- **Night Report:** the [Night Report](night-report.md) groups a night's frames by the campaign they count toward, shows each group with the goal of its filter and what the campaign accepted through it so far, and opens the campaign.
- **Handoffs:** the tool marks a campaign's center on the [Sky Map](sky-map.md), centers the [Framing](framing.md) preview on it, and opens any of its frames in the Files tab of Darkroom. A new campaign is created in the tool, or handed to it prefilled by a Sequencer target, the Framing preview (with the optics of the framing shown), a fixed object of the Sky inspector, or a solved frame of [Plate Solving](plate-solving.md) (with its position angle); it copies by value the optics of a framing, the Main Camera's of the Equipment Setup by default, and takes the camera of the Main Camera.
- **Persistence:** campaigns, their link to a project of Image Stacking, and the operator's decisions about their frames are rows of the operational database, shared by every profile, tab, and browser (see [Persistence and State](persistence-and-state.md)); which frames belong to a campaign is never stored.

## Rules and Limitations

- **A view, never a command:** a campaign moves no device and starts nothing; it only reads frames.
- **Membership is geometry:** a frame belongs to a campaign when it is of its camera, aimed within a tenth of the short side of its field of its center, through the same unbinned image scale, and, when the campaign has an orientation, within two degrees of it (or of its opposite, for a field that is the same turned half a turn). Its name, object, plan, folder, and file name play no part, so the panels of a mosaic are separate campaigns.
- **What a frame knows:** only frames whose capture recorded an aim and optics with a pixel size can match: the Sequencer records the aim of its targets, and Camera Acquisition of the Main Camera the center and orientation of the campaign chosen as its Aim, the main telescope giving the optics; frames of other captures, and frames saved before captures recorded them, are only candidates the operator may attach.
- **Decisions:** the operator may attach a frame of the campaign's camera or exclude any frame; a decision overrides the geometry and is kept until cleared, and is removed with the frame or the campaign. A frame of another camera is never attached.
- **Accepted frames:** every member counts. Exposure is the one the capture requested, else the one of the header; a frame with neither counts with none and is reported apart.
- **Pace:** given only after three nights with frames, as the median of their hours.
- **Plans keep no campaign:** a plan never stores a campaign; a target counts toward a campaign only by geometry, camera, and optics, so a plan imported on another rig matches that rig's campaigns. The setup matches nothing without a Main Camera, a main focal length, and a known pixel size.
- **Stacking is reviewed:** frames reach a project only through the import review, which decides their roles from their headers as any import; a frame whose file was deleted from disk is left out of the import and of the nights not in the project. The server resolves the files a stack imports, never from paths a client sends; the list of a campaign's frames gives each one's path only so it opens in the Files tab of Darkroom.
- **Goal notifications:** a goal is announced once each time its accepted frames come to meet it, never for a goal already met when the server first counted the campaign or when it was saved; the first count after a restart may miss a crossing by a frame changed in place.
- **Optics are a copy:** a campaign keeps the optics it was written with, so a change of telescope or reducer later changes no campaign and frames through other optics stop matching it.
