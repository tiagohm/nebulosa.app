import { useEffect, useMemo, useState } from 'react'
import { useSnapshot } from 'valtio'
import { formatClockTime } from '../../format'
import { openObservingSites } from '../../location/site'
import { useActiveLocation, useDisplayZone } from '../../location/useLocation'
import { describeDisplayZone } from '../../location/zone'
import { activeProfile, astroWeatherPreferences, profileState, setAstroWeatherPreferences } from '../../profile/profile'
import { ASTRO_WEATHER_MODES, type AstroWeatherMode } from '../../profile/schema'
import { EmptyState, WorkspaceLayout } from '../../shell/WorkspaceLayout'
import { Button } from '../../ui/Button'
import { IconButton } from '../../ui/IconButton'
import { Notice } from '../../ui/Notice'
import { SegmentedControl } from '../../ui/SegmentedControl'
import { type AstroWeatherState, astroWeatherState, EMPTY_FORECAST, firstNight, followSite, hasNextNight, loadCurrentNight, loadForecast, MODE_LABELS, nightEnded, nightTitle, OUTLOOK_LABELS, siteKey, stepNight } from './astroweather'
import { AstronomicalConditions, SkyConditions, Sources, WeatherConditions } from './ForecastDetails'
import { ForecastSummary, reasonsText } from './ForecastSummary'
import { ForecastTimeline } from './ForecastTimeline'
import { evaluateNight } from './observing'

// Astro Weather tool: whether a night is worth observing, when, and for what, from forecasts and the local astronomy of the
// site. It reads and commands nothing but those: no device, no profile, no site, no sequence. It always observes from the
// active profile's observing site, followed live. Nights are named in the site's own zone; the display zone of the profile
// only formats the times. Everything here is a forecast, and the page says so with the time it was read. The mode is the
// context of the header and Refresh its action, so the content opens on the night and its outlook.

// How often the current time is read again for what depends on it, in milliseconds; nothing is requested for it.
const CLOCK_INTERVAL_MS = 60_000

// Astro Weather tool.
export function AstroWeather() {
	const profiles = useSnapshot(profileState)
	const state = useSnapshot(astroWeatherState) as AstroWeatherState
	const profile = activeProfile(profiles)
	const { mode } = astroWeatherPreferences(profile.settings)
	const location = useActiveLocation()
	const displayZone = useDisplayZone(location)
	const key = location && siteKey(location)
	const [now, setNow] = useState(() => Date.now())
	const { forecast, night, cursor, forecastError, forecastLoading, nightError } = state

	// Follows the location while the tool is shown; the key holds everything its requests depend on, never the display zone.
	useEffect(() => (location ? followSite(astroWeatherState, location) : undefined), [key])

	// Keeps the current time, which only moves the marks of the timeline and leaves the hours that have passed out of a window.
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), CLOCK_INTERVAL_MS)
		return () => clearInterval(timer)
	}, [])

	// Moves on when the night shown ends with the tool open; asks for no forecast.
	useEffect(() => {
		if (location && night && nightEnded(night, now)) void loadCurrentNight(astroWeatherState, location)
	}, [night, now])

	const shown = forecast ?? EMPTY_FORECAST
	const evaluation = useMemo(() => night && evaluateNight(shown, night, mode, now), [shown, night, mode, now])
	const firstHour = evaluation
		? Math.max(
				0,
				evaluation.segments.findIndex((hour) => hour.end > now),
			)
		: 0
	const index = evaluation ? Math.max(0, cursor === undefined ? firstHour : evaluation.segments.findIndex((hour) => hour.start === cursor)) : 0
	const hour = evaluation?.segments[index]
	const samples = new Map(shown.meteorology.samples.map((sample) => [sample.time, sample]))
	const sample = hour && samples.get(hour.start)
	const ending = hour && samples.get(hour.end)
	const timeZone = displayZone.zone
	const readAt = forecast && (forecast.meteorology.source.fetchedAt ?? forecast.astronomy.source.fetchedAt)

	// Chooses an hour of the night shown by its index.
	function chooseHour(i: number) {
		if (evaluation) astroWeatherState.cursor = evaluation.segments[i].start
	}

	const panel = (
		<>
			{night && (
				<>
					<SkyConditions sample={sample} hour={hour} timeZone={timeZone} />
					<WeatherConditions sample={sample} ending={ending} hour={hour} timeZone={timeZone} />
					<AstronomicalConditions night={night} timeZone={timeZone} />
					<Sources forecast={forecast} timeZone={timeZone} />
				</>
			)}
		</>
	)

	if (!location) {
		return (
			<WorkspaceLayout workspace="tools" title="Astro Weather">
				<EmptyState
					title="No observing site"
					description="Set the observing site of this profile."
					action={
						<Button variant="secondary" onClick={() => openObservingSites()}>
							Choose Observing Site
						</Button>
					}
				/>
			</WorkspaceLayout>
		)
	}

	const back = night && firstNight(night, now, state.currentNightStart)
	const forward = night && hasNextNight(night, forecast)
	const context = <SegmentedControl options={ASTRO_WEATHER_MODES} value={mode} format={(value: AstroWeatherMode) => MODE_LABELS[value]} onChange={(value) => setAstroWeatherPreferences(profileState, { mode: value })} />
	const actions = (
		<Button variant="secondary" disabled={forecastLoading} onClick={() => void loadForecast(astroWeatherState, location)}>
			{forecastLoading ? 'Refreshing…' : 'Refresh'}
		</Button>
	)

	return (
		<WorkspaceLayout workspace="tools" title="Astro Weather" context={context} actions={actions} panel={{ title: 'Details', content: panel }}>
			<div className="h-full overflow-y-auto">
				<div className="flex flex-col gap-5 p-4">
					<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
						<div className="flex items-center gap-1">
							<IconButton icon="stepBack" label={back ? 'The previous night has passed' : 'Previous night'} disabled={!night || back} onClick={() => void stepNight(astroWeatherState, location, -1)} className="pointer-coarse:size-12.5" />
							<span className="min-w-48 text-center text-sm font-semibold text-ink-100 tabular-nums">{night ? nightTitle(night, state.currentNightStart) : 'Computing the night…'}</span>
							<IconButton icon="stepForward" label={forward ? 'Next night' : 'The forecast ends here'} disabled={!forward} onClick={() => void stepNight(astroWeatherState, location, 1)} className="pointer-coarse:size-12.5" />
						</div>
						<div className="min-w-0 text-xs leading-4 text-ink-300 sm:text-right">
							<p className="m-0 font-medium text-ink-200">{readAt === undefined ? 'Forecast, not live observations' : `Forecast read at ${formatClockTime(readAt, timeZone)}, not live observations`}</p>
							<p className="m-0 truncate">{describeDisplayZone(displayZone)}</p>
						</div>
					</div>
					{nightError && <Notice error>{nightError}</Notice>}
					{night && evaluation ? (
						<>
							<ForecastSummary forecast={shown} loaded={!!forecast} loading={forecastLoading} error={forecastError} night={night} evaluation={evaluation} mode={mode} timeZone={timeZone} />
							<div className="flex flex-col gap-2">
								{hour && (
									<div className="flex items-center gap-1">
										<IconButton icon="stepBack" label="Previous hour" disabled={index <= 0} onClick={() => chooseHour(index - 1)} className="pointer-coarse:size-12.5" />
										<IconButton icon="stepForward" label="Next hour" disabled={index >= evaluation.segments.length - 1} onClick={() => chooseHour(index + 1)} className="pointer-coarse:size-12.5" />
										<output className="ml-1 min-w-0 text-sm leading-5 text-ink-200">
											<span className="text-ink-100 tabular-nums">
												{formatClockTime(hour.start, timeZone)}–{formatClockTime(hour.end, timeZone, { named: true })}: {OUTLOOK_LABELS[hour.outlook]}
											</span>
											{reasonsText(hour) && `. ${reasonsText(hour)}`}
										</output>
									</div>
								)}
								<ForecastTimeline forecast={shown} night={night} evaluation={evaluation} timeZone={timeZone} cursor={index} onCursor={chooseHour} now={now} />
							</div>
						</>
					) : (
						!nightError && <EmptyState title="Computing the night" description="The Sun and Moon of this site are computed locally." />
					)}
				</div>
			</div>
		</WorkspaceLayout>
	)
}
