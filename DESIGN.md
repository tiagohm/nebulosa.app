---
name: Nebulosa
description: A warm, dark observatory console for a night of astronomical imaging, its words in Inter and its values in JetBrains Mono.
colors:
    base-000: '#141413'
    base-100: '#1f1e1d'
    base-200: '#262624'
    base-300: '#30302e'
    line-100: '#2c2c29'
    line-200: '#3d3d3a'
    line-300: '#6b6a64'
    ink-100: '#faf9f5'
    ink-200: '#c2c0b6'
    ink-300: '#9c9a92'
    accent: '#d97757'
    accent-hover: '#e3896b'
    accent-subtle: '#3a2620'
    on-accent: '#141413'
    danger: '#e5675e'
    success: '#6cc28a'
    warning: '#e9a13b'
    info: '#6ba6e8'
    scrim: '#0a0a09'
    map-horizon: 'oklch(0.6 0.08 40)'
    map-equator: 'oklch(0.6 0.08 250)'
    map-ecliptic: 'oklch(0.6 0.08 325)'
    map-meridian: 'oklch(0.6 0.08 145)'
    map-deep-sky: 'oklch(0.6 0.08 100)'
    map-sun: 'oklch(0.8 0.14 95)'
    map-moon: 'oklch(0.65 0.12 245)'
    map-planet: 'oklch(0.6 0.14 310)'
    map-asteroid: 'oklch(0.6 0.14 20)'
    map-comet: 'oklch(0.6 0.14 160)'
    map-radiant: 'oklch(0.6 0.08 360)'
    axis-1: 'oklch(0.72 0.08 245)'
    axis-2: 'oklch(0.72 0.08 330)'
    channel-red: 'oklch(0.7 0.09 28)'
    channel-green: 'oklch(0.74 0.09 150)'
    channel-blue: 'oklch(0.72 0.085 250)'
    frame-1: 'oklch(0.72 0.085 35)'
    frame-2: 'oklch(0.74 0.085 85)'
    frame-3: 'oklch(0.72 0.085 140)'
    frame-4: 'oklch(0.72 0.07 195)'
    frame-5: 'oklch(0.7 0.075 250)'
    frame-6: 'oklch(0.72 0.085 345)'
    orbit-1: 'oklch(0.76 0.085 85)'
    orbit-2: 'oklch(0.74 0.08 145)'
    orbit-3: 'oklch(0.74 0.07 200)'
    orbit-4: 'oklch(0.72 0.075 255)'
    orbit-5: 'oklch(0.72 0.08 305)'
    orbit-6: 'oklch(0.74 0.08 355)'
typography:
    headline:
        fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif"
        fontSize: '17.5px'
        fontWeight: 600
        lineHeight: '24.5px'
        letterSpacing: '-0.01em'
    readout:
        fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
        fontSize: '26.25px'
        fontWeight: 600
        lineHeight: '31.5px'
        letterSpacing: '-0.01em'
        fontFeature: 'tnum'
    readout-small:
        fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
        fontSize: '17.5px'
        fontWeight: 600
        lineHeight: '24.5px'
        letterSpacing: '-0.01em'
        fontFeature: 'tnum'
    wordmark:
        fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
        fontSize: '15.75px'
        fontWeight: 600
        lineHeight: '28px'
    title:
        fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif"
        fontSize: '14px'
        fontWeight: 600
        lineHeight: '21px'
    body:
        fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif"
        fontSize: '14px'
        fontWeight: 400
        lineHeight: '21px'
    body-dense:
        fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif"
        fontSize: '12.25px'
        fontWeight: 400
        lineHeight: '17.5px'
    value:
        fontFamily: "'JetBrains Mono', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
        fontSize: '12.25px'
        fontWeight: 400
        lineHeight: '17.5px'
        fontFeature: 'tnum'
    label:
        fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif"
        fontSize: '11px'
        fontWeight: 500
        lineHeight: '14px'
    caption:
        fontFamily: "'Inter', ui-sans-serif, system-ui, sans-serif"
        fontSize: '11px'
        fontWeight: 400
        lineHeight: '14px'
rounded:
    sm: '6px'
    md: '10px'
    lg: '16px'
    xl: '24px'
    full: '9999px'
spacing:
    xs: '3.5px'
    sm: '7px'
    md: '10.5px'
    lg: '14px'
    xl: '21px'
components:
    button-primary:
        backgroundColor: '{colors.accent}'
        textColor: '{colors.on-accent}'
        typography: '{typography.body-dense}'
        rounded: '{rounded.md}'
        padding: '7px 14px'
    button-primary-hover:
        backgroundColor: '{colors.accent-hover}'
    button-secondary:
        backgroundColor: 'transparent'
        textColor: '{colors.ink-100}'
        typography: '{typography.body-dense}'
        rounded: '{rounded.md}'
        padding: '7px 14px'
    button-secondary-hover:
        backgroundColor: '{colors.base-300}'
    button-ghost:
        backgroundColor: 'transparent'
        textColor: '{colors.accent}'
        rounded: '{rounded.md}'
        padding: '7px 14px'
    button-ghost-hover:
        backgroundColor: '{colors.accent-subtle}'
    button-disabled:
        backgroundColor: '{colors.base-300}'
        textColor: '{colors.ink-300}'
    icon-button:
        backgroundColor: 'transparent'
        textColor: '{colors.ink-200}'
        rounded: '{rounded.sm}'
        size: '33.25px'
    icon-button-pressed:
        backgroundColor: '{colors.accent-subtle}'
        textColor: '{colors.accent}'
    input:
        backgroundColor: '{colors.base-200}'
        textColor: '{colors.ink-100}'
        typography: '{typography.value}'
        rounded: '{rounded.sm}'
        padding: '7px 10.5px'
        height: '33.25px'
    segmented-option-selected:
        backgroundColor: '{colors.accent-subtle}'
        textColor: '{colors.accent}'
    status-badge:
        backgroundColor: 'transparent'
        typography: '{typography.caption}'
        rounded: '{rounded.full}'
        padding: '0 8.75px'
        height: '21px'
    tool-card:
        backgroundColor: '{colors.base-000}'
        rounded: '{rounded.md}'
        padding: '10.5px'
    tile:
        backgroundColor: '{colors.base-000}'
        rounded: '{rounded.md}'
        padding: '10.5px'
    popover:
        backgroundColor: '{colors.base-200}'
        rounded: '{rounded.md}'
        padding: '10.5px'
    modal:
        backgroundColor: '{colors.base-200}'
        textColor: '{colors.ink-200}'
        rounded: '{rounded.xl}'
        padding: '21px'
    top-bar:
        backgroundColor: '{colors.base-000}'
        height: '49px'
    navigation-rail:
        backgroundColor: '{colors.base-000}'
        width: '182px'
    status-bar:
        backgroundColor: '{colors.base-000}'
        typography: '{typography.caption}'
        height: '24.5px'
    contextual-panel:
        backgroundColor: '{colors.base-000}'
        width: '320px'
---

# Design System: Nebulosa

<!-- impeccable:design-map -->

Name: Nebulosa
Colors: primary: accent #d97757; neutral: base-000 #141413; signal: danger #e5675e; map: map-horizon oklch(0.6 0.08 40); measurement: axis-1 oklch(0.72 0.08 245); framing: frame-1 oklch(0.72 0.085 35) (+40 more in the sidecar)
Fonts: Inter (headline, title, body, body-dense, label, caption); JetBrains Mono (readout, readout-small, wordmark, value)
Spacing: xs 3.5px, sm 7px, md 10.5px, lg 14px, xl 21px
Radius: sm 6px, md 10px, lg 16px, xl 24px, full 9999px
North Star: "The Observatory Console"
Rules:

- The One Ember Rule. Ember Clay marks what is chosen, focused, running, or the one primary action.
- The Warm Dark Rule. Every neutral is warm.
- The Words First Rule. A signal colour never carries a state alone: the state is a word (Connected, Slewing, Failed) and the colour only tints it.
- The Two Voices Rule. Inter is the UI face of prose, labels, headings, buttons, and menus; JetBrains Mono is the face of every value that can change or be compared.
- The Aligned Digits Rule. Every value that can change or be compared (coordinates, temperatures, counts, times, table numbers) uses tabular figures and is right-aligned against its label.
- The One Owner Rule. Each feature has one owner screen, where it is configured and commanded; other screens show its state as read-only views that link to it.
- The Moment Rule. A screen belongs to a moment of the night, not to a resource.
- The Live Centre Rule. The panel edits; the centre shows what is live. Status lives in the status bar and in the content of the moment's screen, navigation in the rail and the page header, configuration in the contextual panel.
- The Metre Rule. What is read from a distance is a Readout, three to eight of them in a grid for the live quantities of a screen.
- The Labelled Rule. A button whose meaning is not universal carries a visible word; icon-only buttons come in groups of at most six under a visible group label.
- The Flat Desk Rule. Anything that sits in the layout is flat.

Elevation:

- Float: 0 12px 32px rgb(0 0 0 / 0.45)
- Dialog: 0 24px 64px rgb(0 0 0 / 0.55)
- Drawer: -16px 0 48px rgb(0 0 0 / 0.45)

Don't:

- Don't add a light theme, white panels, or large bright fills; the interface is used in the dark.
- Don't drift toward a neon sci-fi HUD: no glowing cyan or purple, scanlines, or space-game chrome.
- Don't bring in glossy consumer SaaS styling: no gradients, no big rounded cards with drop shadows, no marketing flourishes inside the app.
- Don't use cool blue-gray darks; every neutral stays warm.
- Don't put a shadow on anything that sits in the layout; shadows are only for floating layers.
- Don't add a third typeface, set a value in the UI face, or set prose in the mono face.
- Don't let colour carry a state alone.
- Don't add a second global status surface, a second frame, or a second editor of a feature; another screen shows its state as a read-only view that links to its owner.
- Don't leave live state, results, or a graph only in the contextual panel.
- Don't enlarge controls for touch or a coarse pointer; phones keep the desktop's compact sizes, since touch targets cost the vertical space a small screen lacks.

Do:

- Do use the colour tokens (`base-000`…`base-300`, `line-100`/`line-200`, `ink-100`…`ink-300`, `accent`, the four signals) and add a new token in `web/src/index.css` before using a new colour.
- (+10 more)

Map: web/src/sky/palette.ts
Map: web/src/index.css
Map: web/src/ui/
Full: .impeccable/design-full.md (read a section when you need its detail)
