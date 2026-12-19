import type { KernelMoonState, PlanetState, PlannerMoon } from 'api'
import { RAD2DEG } from 'nebulosa/src/core/constants'
import type { Mat3 } from 'nebulosa/src/math/linear-algebra/mat3'
import type { Vec3 } from 'nebulosa/src/math/linear-algebra/vec3'
import { useEffect, useId, useRef } from 'react'
import { useSnapshot } from 'valtio'
import marsTexture from '../../../assets/mars/mars.2k.jpg'
import { formatFixed, formatFullTurn } from '../../format'
import { MoonRenderer } from '../../sky/moon/moon.renderer'
import { useFrameWidth } from '../../ui/chart'
import { KernelMoonMarks, KernelMoonOrbits } from '../planetary/KernelMoonMarks'
import { MoonOrbit } from '../planetary/MoonOrbit'
import { type MoonSelection, type OrbitDisplay, orbitShown } from '../planetary/moons'
import type { ViewBox } from '../planetary/PanZoom'
import { type MoonPosition, type PlanetOrientation, screenOffset } from '../planetary/planetary'
import { placeLabels } from '../saturn/SaturnViewer'
import type { BodyNames } from '../spicekernels/format'
import { type MarsFeature, marsFeaturesState } from './mars'
import { MOON_COLORS, MOON_INITIALS, MOON_LABELS, PLANET_COLORS, PLANET_LABELS } from './planets'

// Schematic view of a planet and its major moons at the tool's instant, over the rectangle the pan and zoom show.
// Everything is drawn in the planet's apparent equatorial radii on the sky (east, north) from the server's geometry,
// with exactly one orientation transform: the oblate outline turned by the position angle of the pole, its night side,
// the sunlit polygon the server computed for the spheroid (the phase and the defect of illumination), the pole, the
// visible half of the equator, the central meridian of Mars, the sub-solar point, the apparent orbit of the selected
// moon or of every moon (MoonOrbit: the far halves dashed and hidden by the disk), and the moons layered by depth, the
// moon of the elongation chosen last and the moon selected for the inspector ringed in the accent (a click on a moon
// selects it), and the other moons the kernels place as small dots (KernelMoonMarks). Mars can be drawn as a globe
// instead, the albedo map of web/assets/mars lit by the Sun and turned as the Earth sees it, on a canvas under the
// drawing (with the renderer of the Moon Inspector), and its classical albedo features named. Marks and labels are
// sized in CSS pixels, so they read the same at every zoom; the compass is drawn beside the view. Colours are the
// planet-* and moon-* tokens of web/src/index.css, schematic, not photometric.

// Smallest drawn radius of a moon, in CSS pixels, so it stays visible at any zoom.
const MINIMUM_RADIUS_PX = 3

// Size of the label of a moon, in CSS pixels.
const LABEL_PX = 12

// Size of the label of an albedo feature, in CSS pixels.
const FEATURE_LABEL_PX = 10

// Width of a character of a label, as a fraction of its size: JetBrains Mono's advance of 0.6 em, with a little room.
const CHARACTER_WIDTH = 0.65

// Gap between a moon and its label or its accent ring, in CSS pixels.
const RING_GAP_PX = 4

// Width of the accent ring and of the lines of the disk, in CSS pixels.
const STROKE_PX = 1.5

// Disk radius, in CSS pixels, from which the albedo features are named: smaller disks would be all labels.
const FEATURE_MINIMUM_DISK_PX = 90

// Smallest cosine of a feature's angle from the disk centre for its name: features near the limb are left unnamed.
const FEATURE_LIMB_COSINE = 0.35

// Most albedo features named at once, the nearest to the disk centre first.
const MAX_FEATURES = 24

// Length of the angular scale bar, as a fraction of the view's width.
const SCALE_FRACTION = 0.2

// Arcseconds of the scale bar, the first that is at most SCALE_FRACTION of the view.
const SCALE_STEPS = [0.01, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 30, 60, 120, 300, 500, 750, 1000].toReversed()

export interface PlanetViewerProps {
	readonly state?: PlanetState
	// Moon positions to draw instead of the exact ones, interpolated while the clock moves.
	readonly positions?: Partial<Record<PlannerMoon, MoonPosition>>
	readonly orientation: PlanetOrientation
	// The rectangle shown, in planet radii (x right, y down).
	readonly box: ViewBox
	// Planet radii per CSS pixel of the view; absent until it is measured.
	readonly radiiPerPixel?: number
	// Moon of the elongation chosen last, ringed in the accent.
	readonly highlight?: PlannerMoon
	// Which apparent orbits are drawn: none, the selected moon's (by default), or every moon's.
	readonly orbits?: OrbitDisplay
	// Whether Mars is drawn as a globe of its albedo map, and whether its albedo features are named.
	readonly showMap: boolean
	readonly showFeatures: boolean
	// The other moons the kernels place, drawn as small dots; absent or empty to draw none.
	readonly kernelMoons?: readonly KernelMoonState[]
	// Names the kernels give their moons.
	readonly names?: BodyNames
	// The moon selected for the inspector, ringed in the accent.
	readonly selectedMoon?: MoonSelection
	// Selects a moon, major or from the kernels.
	readonly onSelectMoon?: (moon: MoonSelection) => void
}

// Rotation from the body-fixed frame of a planet to the drawn view (+X to the right of the screen, +Y up, +Z toward the
// viewer), from its planetocentric sub-Earth longitude and latitude, the position angle of its pole, and the viewer's
// orientation: north up and east left is +X toward the celestial west, the frame of the Moon renderer.
export function globeView(longitude: number, latitude: number, polePositionAngle: number, orientation: PlanetOrientation): Mat3 {
	const e: Vec3 = [Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude)]
	const u: Vec3 = [-Math.sin(latitude) * Math.cos(longitude), -Math.sin(latitude) * Math.sin(longitude), Math.cos(latitude)]
	// The direction of increasing east longitude at the sub-Earth point, which is the right of a north-up, east-left view.
	const r: Vec3 = [u[1] * e[2] - u[2] * e[1], u[2] * e[0] - u[0] * e[2], u[0] * e[1] - u[1] * e[0]]
	const c = Math.cos(polePositionAngle)
	const s = Math.sin(polePositionAngle)
	const sx = orientation === 'north' ? 1 : -1
	const sy = orientation === 'south' ? -1 : 1
	const x = [0, 1, 2].map((i) => sx * (c * r[i] - s * u[i]))
	const y = [0, 1, 2].map((i) => sy * (s * r[i] + c * u[i]))
	return [x[0], x[1], x[2], y[0], y[1], y[2], e[0], e[1], e[2]]
}

// Unit vector of a planetocentric longitude and latitude in the body-fixed frame.
function bodyVector(longitude: number, latitude: number): Vec3 {
	return [Math.cos(latitude) * Math.cos(longitude), Math.cos(latitude) * Math.sin(longitude), Math.sin(latitude)]
}

// The globe of Mars on a canvas under the drawing, lit by the Sun, at the disk's place in the view.
function MarsGlobe({ view, sun, box, width }: { readonly view: Mat3; readonly sun: Vec3; readonly box: ViewBox; readonly width: number }) {
	const canvas = useRef<HTMLCanvasElement>(null)
	const renderer = useRef<MoonRenderer>(undefined)
	const height = (width * box.height) / box.width

	// Creates the renderer and loads the map, once.
	useEffect(() => {
		const instance = new MoonRenderer(canvas.current!)
		renderer.current = instance
		const image = new Image()
		image.src = marsTexture
		image.decode().then(
			() => renderer.current === instance && instance.setTexture(image),
			() => undefined,
		)

		return () => {
			instance.dispose()
			renderer.current = undefined
		}
	}, [])

	// Draws a frame whenever the geometry, the view, or the size changes.
	useEffect(() => {
		if (width === 0) return
		const radius = width / box.width
		renderer.current?.render({ view, sun, viewport: { width, height, centerX: (-box.x / box.width) * width, centerY: (-box.y / box.height) * height, radius }, pixelRatio: window.devicePixelRatio || 1 })
	}, [view, sun, box.x, box.y, box.width, box.height, width])

	return <canvas ref={canvas} className="night-image pointer-events-none absolute inset-0 size-full" />
}

// Schematic view of a planet and its moons.
export function PlanetViewer({ state, positions, orientation, box, radiiPerPixel, highlight, orbits: display = 'selected', showMap, showFeatures, kernelMoons = [], names, selectedMoon, onSelectMoon }: PlanetViewerProps) {
	const viewBox = `${box.x} ${box.y} ${box.width} ${box.height}`
	const pixel = radiiPerPixel ?? box.width / 600
	const id = useId()
	// Width of the view, which places the globe's canvas; followed on the frame shown, the placeholder or the view.
	const [frame, width] = useFrameWidth()
	const catalog = useSnapshot(marsFeaturesState).features

	if (!state) {
		return (
			<div ref={frame} className="relative rounded-md border border-line-100 bg-base-000">
				<svg viewBox={viewBox} className="block h-auto w-full" />
				<p className="absolute inset-0 m-0 flex items-center justify-center p-4 text-center text-sm text-ink-300">Computing the planet at the clock's instant…</p>
			</div>
		)
	}

	const { disk, info, planet } = state
	const ratio = disk.polarRadius / disk.equatorialRadius
	// Screen direction of the projected north pole, which carries the minor axis.
	const [px, py] = screenOffset(Math.sin(disk.polePositionAngle), Math.cos(disk.polePositionAngle), orientation)
	const rotation = Math.atan2(py, px) * RAD2DEG + 90
	const toScreen = ([east, north]: readonly [number, number]) => screenOffset(east, north, orientation)
	const path = (points: readonly (readonly [number, number])[], close: boolean) => points.map((p, i) => `${i === 0 ? 'M' : 'L'}${toScreen(p)[0].toFixed(4)},${toScreen(p)[1].toFixed(4)}`).join('') + (close ? 'Z' : '')
	const globe = planet === 'mars' && showMap
	const view = globe ? globeView(info.subEarthLongitude, info.subEarthLatitude, disk.polePositionAngle, orientation) : undefined
	const sun = bodyVector(info.subSolarLongitude, info.subSolarLatitude)
	const minimum = MINIMUM_RADIUS_PX * pixel
	const label = LABEL_PX * pixel
	const gap = RING_GAP_PX * pixel
	const stroke = STROKE_PX * pixel
	const diskClip = `${id}-disk`
	const outsideMask = `${id}-outside`
	// The pole and the visible half of the equator: the poles sit at ±cos(B) along the projected axis.
	const cosB = Math.cos(info.subEarthLatitude)
	const sinB = Math.sin(info.subEarthLatitude)
	const pole = (sign: number) => [sign * px * cosB * ratio, sign * py * cosB * ratio] as const
	const [mx, my] = [-py, px]
	const equator = Array.from({ length: 33 }, (_, k) => {
		const phi = -Math.PI / 2 + (k * Math.PI) / 32
		const along = Math.sin(phi)
		const across = -sinB * Math.cos(phi) * ratio
		return [along * mx + across * px, along * my + across * py] as const
	})
	const equatorPath = equator.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(4)},${p[1].toFixed(4)}`).join('')
	const north = pole(1)
	const south = pole(-1)
	const subSolar = toScreen([disk.subSolar.east, disk.subSolar.north])
	const moons = state.moons?.moons ?? []
	// The major moons whose apparent orbits are drawn: the selected one, or every one.
	const orbited = moons.filter((moon) => orbitShown(moon.moon, selectedMoon, display))
	const place = (moon: PlannerMoon) => positions?.[moon] ?? moons.find((e) => e.moon === moon)!
	// Screen centre and drawn radius of each moon, and the reach of its accent ring, which its label keeps clear of.
	const marks = moons.map((moon) => {
		const { east, north, depth } = place(moon.moon)
		const [x, y] = screenOffset(east, north, orientation)
		const r = Math.max(moon.radius, minimum)
		const hidden = depth < 0 && moon.disk === 'occulted'
		return { moon, x, y, r, depth, hidden, reach: r + (highlight === moon.moon || selectedMoon === moon.moon ? gap + stroke : 0) }
	})
	const shown = marks.filter((mark) => !mark.hidden)
	const ordered = [...shown.filter((mark) => mark.moon.moon === highlight), ...shown.filter((mark) => mark.moon.moon !== highlight)]
	const labels = new Map(
		placeLabels(
			ordered.map(({ x, y, reach }) => ({ x, y, r: reach })),
			2 * CHARACTER_WIDTH * label,
			label,
			gap,
		).map((place, i) => [ordered[i].moon.moon, place]),
	)
	const behind = shown.filter((mark) => mark.depth < 0)
	const front = shown.filter((mark) => mark.depth >= 0)

	// The albedo features named on the globe: the visible ones away from the limb, nearest the centre first.
	const features: { readonly feature: MarsFeature; readonly x: number; readonly y: number }[] = []
	const diskPx = 1 / pixel

	if (view && showFeatures && diskPx >= FEATURE_MINIMUM_DISK_PX) {
		const candidates: { readonly feature: MarsFeature; readonly x: number; readonly y: number; readonly z: number }[] = []

		for (const feature of catalog ?? []) {
			const b = bodyVector(feature.longitude, feature.latitude)
			const z = view[6] * b[0] + view[7] * b[1] + view[8] * b[2]
			if (z < FEATURE_LIMB_COSINE) continue
			candidates.push({ feature, x: view[0] * b[0] + view[1] * b[1] + view[2] * b[2], y: -(view[3] * b[0] + view[4] * b[1] + view[5] * b[2]), z })
		}

		candidates.sort((a, b) => b.z - a.z)
		// A name is kept only when its box, to the right of its dot, covers no name kept before.
		const text = FEATURE_LABEL_PX * pixel

		for (const candidate of candidates) {
			if (features.length >= MAX_FEATURES) break
			const right = candidate.x + (4 + candidate.feature.name.length * CHARACTER_WIDTH * FEATURE_LABEL_PX) * pixel
			const clear = features.every((kept) => {
				const keptRight = kept.x + (4 + kept.feature.name.length * CHARACTER_WIDTH * FEATURE_LABEL_PX) * pixel
				return candidate.x > keptRight || right < kept.x || Math.abs(candidate.y - kept.y) > text
			})
			if (clear) features.push(candidate)
		}
	}

	// A moon: a filled disk, ringed in the accent when its elongation was chosen, with its label.
	const moonMark = ({ moon, x, y, r }: (typeof marks)[number]) => {
		const ringed = highlight === moon.moon || selectedMoon === moon.moon
		const text = labels.get(moon.moon)!
		return (
			<g key={moon.moon} className={onSelectMoon ? 'cursor-pointer' : undefined} onClick={onSelectMoon && (() => onSelectMoon(moon.moon))}>
				<circle cx={x} cy={y} r={r} fill={moon.eclipse === 'umbra' ? 'none' : MOON_COLORS[moon.moon]} fillOpacity={moon.eclipse === 'penumbra' ? 0.5 : 1} stroke={MOON_COLORS[moon.moon]} strokeWidth={r * 0.35}>
					<title>{`${MOON_LABELS[moon.moon]}${moon.disk === 'transit' ? ', in front of the disk' : ''}${moon.eclipse === 'umbra' ? `, in the shadow of ${PLANET_LABELS[planet]}` : ''}${ringed ? ', at the chosen elongation' : ''}`}</title>
				</circle>
				{ringed && <circle cx={x} cy={y} r={r + gap} fill="none" stroke="var(--color-accent)" strokeWidth={stroke} />}
				<text x={text.x} y={text.y} fontSize={label} fontWeight={ringed ? 600 : 400} textAnchor="middle" dominantBaseline="central" fill={ringed ? 'var(--color-ink-100)' : 'var(--color-ink-200)'}>
					{MOON_INITIALS[moon.moon]}
				</text>
			</g>
		)
	}

	// The angular scale bar: the longest of SCALE_STEPS that fits SCALE_FRACTION of the view, in the lower left corner.
	const radiusArcsec = disk.equatorialRadius * RAD2DEG * 3600
	const scale = SCALE_STEPS.find((arcsec) => arcsec / radiusArcsec <= box.width * SCALE_FRACTION)
	const scaleLength = scale && scale / radiusArcsec
	const scaleX = box.x + 16 * pixel
	const scaleY = box.y + box.height - 16 * pixel

	const outline = <ellipse cx={0} cy={0} rx={1} ry={ratio} transform={`rotate(${rotation})`} />

	return (
		<div ref={frame} className="relative overflow-hidden rounded-md border border-line-100 bg-base-000">
			{view && width > 0 && <MarsGlobe view={view} sun={sun} box={box} width={width} />}
			<svg viewBox={viewBox} className="relative block h-auto w-full">
				<title>{`${PLANET_LABELS[planet]}${moons.length > 0 ? ' and its moons' : ''}, ${formatFixed(box.width / 2, 1)} radii either side, ${orientation === 'north' ? 'north up and east left' : orientation === 'south' ? 'south up' : 'north up and east right'}`}</title>
				<defs>
					<clipPath id={diskClip}>{outline}</clipPath>
					<mask id={outsideMask}>
						<rect x={box.x} y={box.y} width={box.width} height={box.height} fill="white" />
						<ellipse cx={0} cy={0} rx={1} ry={ratio} transform={`rotate(${rotation})`} fill="black" />
					</mask>
				</defs>
				<g mask={`url(#${outsideMask})`}>
					{orbited.map((moon) => (
						<MoonOrbit key={moon.moon} orbit={moon.orbit} half="far" name={MOON_LABELS[moon.moon]} color={MOON_COLORS[moon.moon]} orientation={orientation} pixel={pixel} />
					))}
					<KernelMoonOrbits moons={kernelMoons} half="far" selected={selectedMoon} display={display} names={names} orientation={orientation} pixel={pixel} />
				</g>
				<g mask={`url(#${outsideMask})`}>
					<KernelMoonMarks moons={kernelMoons.filter((moon) => moon.depth < 0)} orientation={orientation} pixel={pixel} selected={typeof selectedMoon === 'number' ? selectedMoon : undefined} names={names} onSelect={onSelectMoon} />
					{behind.map(moonMark)}
				</g>
				{!view && (
					<>
						<ellipse cx={0} cy={0} rx={1} ry={ratio} transform={`rotate(${rotation})`} fill="var(--color-planet-night)" stroke="var(--color-line-200)" strokeWidth={pixel} />
						{disk.illuminated.length > 0 && (
							<path d={path(disk.illuminated, true)} fill={PLANET_COLORS[planet]} clipPath={`url(#${diskClip})`}>
								<title>{`The sunlit part of ${PLANET_LABELS[planet]}`}</title>
							</path>
						)}
					</>
				)}
				{view && <ellipse cx={0} cy={0} rx={1} ry={ratio} transform={`rotate(${rotation})`} fill="none" stroke="var(--color-line-200)" strokeWidth={pixel} />}
				<g clipPath={`url(#${diskClip})`} fill="none" strokeWidth={pixel}>
					<path d={equatorPath} stroke="var(--color-ink-300)" strokeOpacity={0.6} strokeDasharray={`${2 * pixel} ${2 * pixel}`}>
						<title>Equator</title>
					</path>
					{info.centralMeridian !== undefined && (
						<line x1={south[0]} y1={south[1]} x2={north[0]} y2={north[1]} stroke="var(--color-ink-200)" strokeOpacity={0.8} strokeDasharray={`${4 * pixel} ${2 * pixel}`}>
							<title>{`Central meridian, ${formatFullTurn(info.centralMeridian, 1)} W`}</title>
						</line>
					)}
				</g>
				<line x1={north[0]} y1={north[1]} x2={north[0] + px * 0.25} y2={north[1] + py * 0.25} stroke="var(--color-ink-200)" strokeWidth={stroke}>
					<title>North pole</title>
				</line>
				{disk.subSolar.visible && (
					<circle cx={subSolar[0]} cy={subSolar[1]} r={3 * pixel} fill="var(--color-saturn-sun)" stroke="var(--color-base-000)" strokeWidth={pixel}>
						<title>Sub-solar point</title>
					</circle>
				)}
				{features.map(({ feature, x, y }) => (
					<g key={feature.id}>
						<circle cx={x} cy={y} r={1.5 * pixel} fill="var(--color-ink-100)" fillOpacity={0.8} />
						<text x={x + 4 * pixel} y={y} fontSize={FEATURE_LABEL_PX * pixel} dominantBaseline="central" fill="var(--color-ink-100)" stroke="var(--color-base-000)" strokeWidth={2.5 * pixel} paintOrder="stroke">
							{feature.name}
						</text>
					</g>
				))}
				{orbited.map((moon) => (
					<MoonOrbit key={moon.moon} orbit={moon.orbit} half="near" name={MOON_LABELS[moon.moon]} color={MOON_COLORS[moon.moon]} orientation={orientation} pixel={pixel} />
				))}
				<KernelMoonOrbits moons={kernelMoons} half="near" selected={selectedMoon} display={display} names={names} orientation={orientation} pixel={pixel} />
				{front.map(moonMark)}
				<KernelMoonMarks moons={kernelMoons.filter((moon) => moon.depth >= 0)} orientation={orientation} pixel={pixel} selected={typeof selectedMoon === 'number' ? selectedMoon : undefined} names={names} onSelect={onSelectMoon} />
				{scale !== undefined && scaleLength !== undefined && (
					<g>
						<line x1={scaleX} x2={scaleX + scaleLength} y1={scaleY} y2={scaleY} stroke="var(--color-ink-200)" strokeWidth={stroke} />
						<text x={scaleX} y={scaleY - 6 * pixel} fontSize={11 * pixel} fill="var(--color-ink-300)">
							{scale < 1 ? `${Number(scale.toFixed(2))}″` : scale < 60 ? `${Number(scale.toFixed(2))}″` : `${Number((scale / 60).toFixed(2))}′`}
						</text>
					</g>
				)}
			</svg>
		</div>
	)
}
