import type { SkyObserver, SunEventsResponse } from 'api'
import { cn } from 'cn'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { useSnapshot } from 'valtio'
import { dateTimeFormat, formatLocalTime } from '../format'
import { aborted } from '../http'
import { nextOffsetChange, type WallTime, wallTimeToInstant, zonedWallTime, zoneShortName } from '../location/zone'
import { Button } from '../ui/Button'
import { IconButton } from '../ui/IconButton'
import { Select } from '../ui/Select'
import { StatusBadge, type StatusTone } from '../ui/StatusBadge'
import { pauseSkyTime, playSkyTime, SKY_TIME_RATES, type SkyClock, setSkyTime, setSkyTimeNow, skyClock, skyTime, stepSkyTime } from './clock'
import { adjacentSunEvent, fetchSunEvents, SUN_EVENT_NAMES } from './sunEvents'

// Time bar of the Sky workspace, below the star map: shows and edits the simulated instant in the profile's display zone,
// returns to the real time, steps it, jumps to the previous or next sunset, astronomical dusk or dawn, or sunrise of the
// active site, and plays it at a chosen speed, forwards or backwards. A typed date or time is held while its field has
// focus and shown once typing pauses, on Enter, or when the field is left, so playing never overwrites it and a year
// typed digit by digit never moves the map through the years on the way. A reading the clocks of the zone repeat shows
// the first of its two instants and offers the second; one they skip is refused and offers the first reading after the
// gap; each notice lasts only while the clock still shows what it describes. Changing the zone only reads the same
// instant again. Only this bar re-renders as the instant advances; the map follows the clock on its own.

export interface TimeControllerProps {
	// IANA time zone the instant is shown and entered in.
	readonly timeZone: string
	// Active observing site, whose Sun events the bar jumps between; absent when the profile has none.
	readonly observer?: SkyObserver
}

// Step sizes, by label, in milliseconds. The sidereal day (23 h 56 m 4.091 s) is one turn of the Earth relative to the
// stars, so a step of it brings the stars back to the same place in the sky while the Sun, the Moon, and the planets move.
const STEPS = { '1 min': 60_000, '1 hour': 3_600_000, '1 sidereal day': 86_164_091, '1 day': 86_400_000, '1 week': 604_800_000 } as const

// Label of a step size.
type StepLabel = keyof typeof STEPS

// Step size labels in menu order.
const STEP_LABELS = Object.keys(STEPS) as StepLabel[]

// Text of a step size in its menu, short enough for the trigger: the sidereal day by its length.
const STEP_TEXT: Readonly<Record<StepLabel, string>> = { '1 min': '1 min', '1 hour': '1 hour', '1 sidereal day': '23 h 56 m', '1 day': '1 day', '1 week': '1 week' }

// Speed option: a rate of SKY_TIME_RATES (simulated seconds per real second), as text; the direction is chosen apart.
type RateOption = `${(typeof SKY_TIME_RATES)[number]}`

// Speed options in menu order, slowest first.
const RATE_OPTIONS = SKY_TIME_RATES.map((rate) => `${rate}`) as RateOption[]

// Interval in milliseconds at which the shown instant is redrawn, while playing and otherwise.
const REDRAW_MS = { playing: 250, idle: 1_000 } as const

// Pause in typing after which a held date or time is shown, in milliseconds: longer than the gap between the keys of a
// value typed at once, so a year is shown when complete, short enough that a date picked from the calendar shows at once.
const COMMIT_DELAY_MS = 600

// Classes of the native date and time inputs: the working size with aligned digits, and on phones 43.75 px tall, sharing
// their row.
const inputClass = 'box-border h-9.5 min-w-0 rounded-sm border border-line-200 bg-base-200 px-2 font-mono text-sm text-ink-100 tabular-nums [color-scheme:dark] hover:border-ink-300 focus:border-accent focus:outline-none max-sm:h-12.5 max-sm:flex-1'

// Classes of the bar's icon buttons and Now: 43.75 px touch targets on phones, where the bar wraps to rows of its own,
// and the 33.25 px toolbar size elsewhere.
const TOUCH_BUTTON = 'max-sm:size-12.5'

// Classes of the bar's selects: wide enough for their longest option, and on phones 43.75 px tall like the buttons,
// taking the room their row leaves.
const SELECT_CLASS = 'w-36 flex-none max-sm:w-auto max-sm:flex-1 max-sm:[&_[role=combobox]]:h-12.5'

// Formats a rate in simulated seconds per real second, negative backwards: "1 min/s", "−1 h/s", "10×".
function formatRate(rate: number) {
	const sign = rate < 0 ? '−' : ''
	const value = Math.abs(rate)
	if (value === 86400) return `${sign}1 day/s`
	if (value >= 3600) return `${sign}${value / 3600} h/s`
	if (value >= 60) return `${sign}${value / 60} min/s`
	return `${sign}${value}×`
}

// Says a rate in words: "1 hour per second backwards", "10 times real time".
function describeRate(rate: number) {
	const value = Math.abs(rate)
	const speed = value === 86400 ? '1 day per second' : value >= 3600 ? `${value / 3600} hours per second` : value >= 60 ? `${value / 60} minutes per second` : value === 1 ? 'real-time speed' : `${value} times real time`
	return rate < 0 ? `${speed}, backwards` : speed
}

// Pads a number to two digits.
function pad(value: number, length = 2) {
	return `${value}`.padStart(length, '0')
}

// Value of a date input for a wall time: "2026-10-18".
function dateValue(wall: WallTime) {
	return `${pad(wall.year, 4)}-${pad(wall.month)}-${pad(wall.day)}`
}

// Value of a time input for a wall time: "21:30:05".
function timeValue(wall: WallTime) {
	return `${pad(wall.hour)}:${pad(wall.minute)}:${pad(wall.second)}`
}

// Calendar date of an instant (Unix milliseconds) in a zone, spelled out so no reader takes the day for the month:
// "Nov 4, 2018".
function spelledDate(time: number, timeZone: string) {
	return dateTimeFormat({ timeZone, year: 'numeric', month: 'short', day: 'numeric' }).format(time)
}

// Key of the clock's state: a notice is shown only while the clock is in the state it was written for.
function clockKey({ mode, anchor, startedAt, rate }: Readonly<SkyClock>) {
	return `${mode}|${anchor}|${startedAt}|${rate}`
}

// Notice about the latest edit, for the clock state it describes.
interface ClockNotice {
	// What the edit could not show exactly, in words.
	readonly text: string
	// Warning for a refused reading, information for a repeated one.
	readonly tone: 'warning' | 'info'
	// Instant the notice offers to show instead, Unix milliseconds, with the command's name and the notice that describes
	// that instant, if any; absent without one.
	readonly offer?: { readonly label: string; readonly time: number; readonly notice?: () => Omit<ClockNotice, 'clock'> }
	// Key of the clock state the notice describes.
	readonly clock: string
}

// Notice of a reading the clocks repeat, showing one of its two instants (Unix milliseconds) and offering the other.
function repeatedNotice(wall: WallTime, earlier: number, later: number, second: boolean, timeZone: string): Omit<ClockNotice, 'clock'> {
	const shown = second ? later : earlier
	const other = second ? earlier : later
	const text = `${timeValue(wall)} happens twice on ${spelledDate(shown, timeZone)} in ${timeZone}: showing the ${second ? 'second' : 'first'}, ${zoneShortName(timeZone, shown)}.`
	return { text, tone: 'info', offer: { label: `Show the ${second ? 'first' : 'second'}`, time: other, notice: () => repeatedNotice(wall, earlier, later, !second, timeZone) } }
}

// Notice of a reading the clocks skip, offering the first reading after the gap.
function skippedNotice(wall: WallTime, timeZone: string): Omit<ClockNotice, 'clock'> {
	const local = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second)
	const change = nextOffsetChange(timeZone, local - 2 * 86_400_000, 4 * 86_400_000)

	if (!change) return { text: `${timeValue(wall)} does not exist on ${dateValue(wall)} in ${timeZone}: the clocks skip it.`, tone: 'warning' }

	const after = timeValue(zonedWallTime(change.time, timeZone))
	return { text: `${timeValue(wall)} does not exist on ${spelledDate(change.time, timeZone)} in ${timeZone}: the clocks skip it and go on at ${after}.`, tone: 'warning', offer: { label: `Show ${after}`, time: change.time } }
}

// Native date or time input that holds what is typed while it has focus: the value is shown as it was when the field
// took focus, and what is typed is handed to onCommit once typing pauses, on Enter, or when the field is left; Escape
// drops it. A field left untouched commits nothing.
function ClockInput({ type, value, title, onCommit }: { readonly type: 'date' | 'time'; readonly value: string; readonly title: string; readonly onCommit: (text: string) => void }) {
	// Value held while the field has focus; shown only while it still has it, so a focus that never ended in a blur
	// cannot freeze the field.
	const [draft, setDraft] = useState<string>()
	const input = useRef<HTMLInputElement>(null)
	// Whether the held value was typed and not committed yet.
	const edited = useRef(false)
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

	useEffect(() => () => clearTimeout(timer.current), [])

	// Hands a typed value over once; an empty or partial value is ignored by the caller.
	function commit(text: string) {
		clearTimeout(timer.current)
		if (!edited.current) return
		edited.current = false
		if (text) onCommit(text)
	}

	function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
		if (e.key === 'Enter') commit(e.currentTarget.value)
		else if (e.key === 'Escape') {
			clearTimeout(timer.current)
			edited.current = false
			setDraft(undefined)
			e.currentTarget.blur()
		}
	}

	return (
		<input
			ref={input}
			type={type}
			step={type === 'time' ? 1 : undefined}
			title={title}
			value={draft !== undefined && input.current === document.activeElement ? draft : value}
			onFocus={(e) => setDraft(e.currentTarget.value)}
			onChange={(e) => {
				const text = e.currentTarget.value
				setDraft(text)
				edited.current = true
				clearTimeout(timer.current)
				timer.current = setTimeout(() => commit(text), COMMIT_DELAY_MS)
			}}
			onBlur={(e) => {
				commit(e.currentTarget.value)
				setDraft(undefined)
			}}
			onKeyDown={handleKeyDown}
			className={inputClass}
		/>
	)
}

// Sun events around the instant shown for an observer, asked again when the civil date, the zone, or the observer
// changes. A span of the same observer and zone is kept while the next one loads: it lists every event it covers, so it
// never names a wrong one. Undefined without an observer, before the first answer, and after a failure.
function useSunEvents(time: number, date: string, observer: SkyObserver | undefined, timeZone: string) {
	const [span, setSpan] = useState<{ readonly key: string; readonly value?: SunEventsResponse; readonly failed?: boolean }>()
	const key = observer ? `${observer.latitude},${observer.longitude},${observer.elevation}|${timeZone}` : undefined
	// Latest instant and observer, read when the date or the key changes rather than on every redraw.
	const latest = useRef({ time, observer })
	latest.current = { time, observer }

	useEffect(() => {
		const { time, observer } = latest.current
		if (!observer || !key) return undefined
		const controller = new AbortController()
		fetchSunEvents(time, observer, timeZone, controller.signal).then(
			(value) => setSpan({ key, value }),
			(error: unknown) => {
				if (!aborted(error)) setSpan({ key, failed: true })
			},
		)
		return () => controller.abort()
	}, [date, key, timeZone])

	return span?.key === key ? span : undefined
}

// Time bar of the Sky workspace.
export function TimeController({ timeZone, observer }: TimeControllerProps) {
	const clock = useSnapshot(skyClock)
	const [step, setStep] = useState<StepLabel>('1 hour')
	const [, redraw] = useState(0)
	const [notice, setNotice] = useState<ClockNotice>()
	const time = skyTime(clock, Date.now())
	const wall = zonedWallTime(time, timeZone)
	const playing = clock.mode === 'playing'
	const backwards = clock.rate < 0
	const sunEvents = useSunEvents(time, dateValue(wall), observer, timeZone)
	const shownNotice = notice?.clock === clockKey(clock) ? notice : undefined
	const offer = shownNotice?.offer

	useEffect(() => {
		if (clock.mode === 'fixed') return
		const timer = setInterval(() => redraw((n) => n + 1), playing ? REDRAW_MS.playing : REDRAW_MS.idle)
		return () => clearInterval(timer)
	}, [clock.mode, playing])

	// Shows the instant of an edited date or time; a partial value is ignored. A reading the clocks repeat shows its first
	// instant and one they skip changes nothing; both say so.
	function edit(next: Partial<WallTime>) {
		if (Object.values(next).some((value) => !Number.isFinite(value))) return
		const target = { ...wall, ...next }
		const instant = wallTimeToInstant(target, timeZone)

		if (instant.kind === 'nonexistent') {
			setNotice({ ...skippedNotice(target, timeZone), clock: clockKey(skyClock) })
			return
		}

		setSkyTime(skyClock, instant.kind === 'exact' ? instant.time : instant.earlier)
		setNotice(instant.kind === 'ambiguous' ? { ...repeatedNotice(target, instant.earlier, instant.later, false, timeZone), clock: clockKey(skyClock) } : undefined)
	}

	// Shows the instant a notice offers, with the notice that describes it, if any.
	function acceptOffer(offer: NonNullable<ClockNotice['offer']>) {
		setSkyTime(skyClock, offer.time)
		setNotice(offer.notice && { ...offer.notice(), clock: clockKey(skyClock) })
	}

	// Jump button to the previous (−1) or next (1) Sun event, named by the event it reaches or by why there is none.
	function sunEventButton(direction: 1 | -1) {
		const span = sunEvents?.value && time >= sunEvents.value.start && time < sunEvents.value.end ? sunEvents.value : undefined
		const event = span && adjacentSunEvent(span, time, direction)
		const which = direction > 0 ? 'Next' : 'Previous'
		const label = !observer
			? `${which} sunset, twilight, or sunrise (needs an observing site)`
			: sunEvents?.failed
				? `${which} sunset, twilight, or sunrise (could not be computed)`
				: !span
					? `${which} sunset, twilight, or sunrise (computing…)`
					: event
						? `${which}: ${SUN_EVENT_NAMES[event.kind]} ${formatLocalTime(event.time, timeZone, time, false)}`
						: `No ${direction > 0 ? 'later' : 'earlier'} sunset, astronomical twilight, or sunrise within a day`

		return <IconButton icon={direction > 0 ? 'skipToEnd' : 'skipToStart'} label={label} disabled={!event} onClick={() => event && setSkyTime(skyClock, event.time)} className={TOUCH_BUTTON} />
	}

	const status: { readonly tone: StatusTone; readonly label: string; readonly title: string } =
		clock.mode === 'now'
			? { tone: 'muted', label: 'Real time', title: 'The map shows the real current time' }
			: playing
				? { tone: 'active', label: 'Playing', title: `The map shows a simulated time running at ${describeRate(clock.rate)}` }
				: { tone: 'neutral', label: 'Simulated time', title: 'The map shows a fixed simulated time' }

	return (
		<div className="flex min-h-12 flex-none flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-line-100 bg-base-100 px-2 py-1.5">
			<Button variant="secondary" disabled={clock.mode === 'now'} onClick={() => setSkyTimeNow(skyClock)} title={clock.mode === 'now' ? 'The map already shows the real current time' : 'Show the real current time (N)'} className="flex-none max-sm:order-3 max-sm:h-12.5">
				Now
			</Button>
			<div className="flex min-w-0 items-center gap-2 max-sm:order-1 max-sm:w-full">
				<ClockInput
					type="date"
					title={`Date in ${timeZone}`}
					value={dateValue(wall)}
					onCommit={(text) => {
						const [year, month, day] = text.split('-').map(Number)
						edit({ year, month, day })
					}}
				/>
				<ClockInput
					type="time"
					title={`Time in ${timeZone}`}
					value={timeValue(wall)}
					onCommit={(text) => {
						const [hour, minute, second = 0] = text.split(':').map(Number)
						edit({ hour, minute, second })
					}}
				/>
				<span className="flex-none font-mono text-sm text-ink-200" title={timeZone}>
					{zoneShortName(timeZone, time)}
				</span>
			</div>
			<div className="flex items-center gap-1 max-sm:order-2 max-sm:w-full">
				{sunEventButton(-1)}
				<IconButton icon="stepBack" label={`Back ${step}`} onClick={() => stepSkyTime(skyClock, -STEPS[step])} className={TOUCH_BUTTON} />
				<Select title="Step" options={STEP_LABELS} value={step} format={(label) => STEP_TEXT[label]} onChange={setStep} className={SELECT_CLASS} />
				<IconButton icon="stepForward" label={`Forward ${step}`} onClick={() => stepSkyTime(skyClock, STEPS[step])} className={TOUCH_BUTTON} />
				{sunEventButton(1)}
			</div>
			<div className="flex items-center gap-1 max-sm:order-3 max-sm:min-w-0 max-sm:flex-1">
				<IconButton icon={playing ? 'pause' : 'play'} label={playing ? 'Pause' : 'Play'} onClick={() => (playing ? pauseSkyTime(skyClock) : playSkyTime(skyClock, clock.rate))} className={TOUCH_BUTTON} />
				<IconButton icon="reverse" label={backwards ? 'Running backwards: run forwards' : 'Run backwards'} pressed={backwards} onClick={() => (playing ? playSkyTime(skyClock, -clock.rate) : (skyClock.rate = -clock.rate))} className={TOUCH_BUTTON} />
				<Select
					title="Speed"
					options={RATE_OPTIONS}
					value={`${Math.abs(clock.rate)}` as RateOption}
					format={(option) => formatRate(backwards ? -Number(option) : Number(option))}
					onChange={(option) => {
						const rate = backwards ? -Number(option) : Number(option)
						if (playing) playSkyTime(skyClock, rate)
						else skyClock.rate = rate
					}}
					className={SELECT_CLASS}
				/>
			</div>
			<div className="ml-auto flex-none max-sm:hidden">
				<StatusBadge tone={status.tone} label={status.label} title={status.title} />
			</div>
			{shownNotice && (
				<p className={cn('m-0 flex basis-full flex-wrap max-sm:order-4 items-center gap-x-3 gap-y-1 text-xs', shownNotice.tone === 'warning' ? 'text-warning' : 'text-ink-200')}>
					<span>{shownNotice.text}</span>
					{offer && (
						<Button variant="ghost" size="sm" onClick={() => acceptOffer(offer)}>
							{offer.label}
						</Button>
					)}
				</p>
			)}
		</div>
	)
}
