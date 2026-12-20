import { useEffect, useMemo } from 'react'
import { useSnapshot } from 'valtio'
import { formatSentence } from '../format'
import { useActiveLocation } from '../location/useLocation'
import { activeProfile, astroWeatherPreferences, profileState } from '../profile/profile'
import { navigate, routeState, toolRoute } from '../shell/route'
import { type AstroWeatherState, astroWeatherState, followCurrentNight, keepNightsCurrent, moonText, nightLight, nightTitle, siteKey } from '../tools/astroweather/astroweather'
import { Verdict } from '../tools/astroweather/ForecastSummary'
import { evaluateNight } from '../tools/astroweather/observing'
import { Button } from '../ui/Button'
import { Icon } from '../ui/Icon'
import { NightBand } from '../ui/NightBand'
import { Notice } from '../ui/Notice'
import { SectionHeading } from '../ui/SectionHeading'
import { Tile } from '../ui/Tile'
import { useNow } from '../useNow'
import { moonLane } from './tonight'

// The night to come, the card Tonight leads with while nothing runs: the night in progress or the coming one of the active
// site on the shared night band, with the Moon above the horizon as its lane and now as a line, the Moon in words, and the
// outlook of the profile's weather mode with its window, the same reading the Weather tab shows. It reads the Astro
// Weather mirror of the tab and asks it for the current night and the forecast of the site, as the Weather tab does, so
// opening that tab afterwards finds them read. The band and the Moon are computed from the site alone and show without a
// forecast, which then says it is being read or that there is none. It commands nothing; its one button opens the Weather
// tab.

// How often the current time is read again, in milliseconds, which moves the line of now and the window left.
const CLOCK_INTERVAL_MS = 60_000

// The night to come at the active site; zone is the IANA zone the times are shown in. Nothing without a site.
export function TonightNight({ zone }: { readonly zone: string }) {
	const profiles = useSnapshot(profileState)
	const state = useSnapshot(astroWeatherState) as AstroWeatherState
	const location = useActiveLocation()
	const key = location && siteKey(location)
	const now = useNow(true, CLOCK_INTERVAL_MS)
	const { mode } = astroWeatherPreferences(activeProfile(profiles).settings)
	// The mirror may still hold the values of another site until the effect below follows this one.
	const current = key !== undefined && state.siteKey === key
	const night = current ? state.night : undefined
	const forecast = current ? state.forecast : undefined
	const evaluation = useMemo(() => night && forecast && evaluateNight(forecast, night, mode, now), [night, forecast, mode, now])

	// Follows the site while the card is shown; the key holds everything its requests depend on, never the display zone.
	useEffect(() => (location ? followCurrentNight(astroWeatherState, location) : undefined), [key])

	// Moves on to the next night once the one shown ended with the card in sight; asks for no forecast.
	useEffect(() => {
		if (location && night) void keepNightsCurrent(astroWeatherState, location, now)
	}, [night, now])

	if (!location) return null

	return (
		<Tile>
			<div className="flex flex-wrap items-center gap-2">
				<SectionHeading>{night ? nightTitle(night, state.currentNightStart) : 'Tonight'}</SectionHeading>
				<span className="ml-auto">
					<Button variant="secondary" onClick={() => navigate(routeState, toolRoute('astro-weather'))}>
						Open Weather
					</Button>
				</span>
			</div>
			{night ? (
				<>
					<NightBand night={nightLight(night)} lanes={[moonLane(night, zone)]} zone={zone} lines={[{ time: now, look: 'solid', label: 'now' }]} legend={[{ look: 'solid', label: 'Moon up' }]} />
					<p className="m-0 text-sm leading-5 text-ink-200 tabular-nums">Moon {moonText(night, zone)}</p>
					{evaluation ? <Verdict evaluation={evaluation} mode={mode} timeZone={zone} /> : <NoForecast loading={state.forecastLoading} error={state.forecastError} />}
				</>
			) : state.nightError ? (
				<Notice error>{formatSentence(state.nightError)}</Notice>
			) : (
				<p className="m-0 text-sm leading-5 text-ink-300">Computing the night…</p>
			)}
		</Tile>
	)
}

// Line in place of the outlook while there is no forecast: that it is being read, or that there is none and why.
function NoForecast({ loading, error }: { readonly loading: boolean; readonly error?: string }) {
	if (loading) return <p className="m-0 text-sm leading-5 text-ink-300">Reading the forecast…</p>

	return (
		<p className="m-0 flex items-center gap-2 text-sm leading-5 text-ink-200">
			<Icon name="warning" className="size-4 flex-none text-warning" />
			<span>
				<span className="font-semibold text-ink-100">No forecast.</span> {error ? formatSentence(error) : 'The forecast services cannot be reached.'}
			</span>
		</p>
	)
}
