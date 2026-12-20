import { equatorialToJ2000 } from 'nebulosa/src/astronomy/coordinates/coordinate'
import { timeUnix } from 'nebulosa/src/astronomy/time/time'
import type { Focuser, Mount, Rotator } from 'nebulosa/src/devices/indi/device'
import { completeFitsHeader } from 'nebulosa/src/io/formats/fits/completion'
import type { FitsHeaderCard } from 'nebulosa/src/io/formats/fits/fits'
import { completeXisfHeader } from 'nebulosa/src/io/formats/xisf/completion'
import { formatDEC, formatRA, normalizeAngle, toDeg } from 'nebulosa/src/math/units/angle'
import { toMeter } from 'nebulosa/src/math/units/distance'

// Self-describing frames: the facts a saved frame's file must carry whatever connection each device is on, and their
// completion into the bytes a driver sent. A driver only stamps the devices it snoops itself, and an INDI driver snoops
// only devices of its own server, so a wheel or a mount on another connection, and the object the operator named, would
// be missing from the file. The facts are read when the exposure is commanded, the instant DATE-OBS names, and only added
// where the driver wrote nothing, except OBJECT, which the request replaces when it names one: the operator, not the
// driver, knows what the frame is of. The formats and units are those of the Alpaca header of the toolkit, so INDI and
// Alpaca frames read the same: RA and DEC in degrees (J2000), OBJCTRA and OBJCTDEC sexagesimal, FOCALLEN in millimeters.

// What a saved frame's header states about what it is of and what took it; each fact is absent when unknown.
export interface FrameHeaderFacts {
	// Name of what the frame is of, as the request gives it.
	readonly object?: string
	// Name of the filter in front of the sensor.
	readonly filter?: string
	// Right ascension the mount points at, J2000, radians.
	readonly rightAscension?: number
	// Declination the mount points at, J2000, radians.
	readonly declination?: number
	// Side of the pier the mount points from.
	readonly pierSide?: 'EAST' | 'WEST'
	// Latitude of the site the mount reports, radians.
	readonly siteLatitude?: number
	// Longitude of the site the mount reports, east positive, radians.
	readonly siteLongitude?: number
	// Elevation of the site the mount reports, AU.
	readonly siteElevation?: number
	// Position of the focuser, in its steps.
	readonly focuserPosition?: number
	// Temperature the focuser reports, degrees Celsius.
	readonly focuserTemperature?: number
	// Mechanical angle of the rotator, degrees.
	readonly rotatorAngle?: number
	// Effective focal length of the telescope the camera images through, focal multiplier included, millimeters, > 0.
	readonly focalLength?: number
}

// Devices a frame's facts are read from, each counted only while connected.
export interface FrameHeaderDevices {
	readonly mount?: Mount
	readonly focuser?: Focuser
	readonly rotator?: Rotator
}

// Reads the facts of a frame whose exposure is commanded at time (Unix milliseconds, UTC): object, filter, and effective
// focal length (millimeters) as given, and the state of the connected mount (its coordinates of date converted to J2000 at
// time, and its site, each once the driver published one), focuser, and rotator.
export function frameHeaderFacts(object: string | undefined, filter: string | undefined, { mount, focuser, rotator }: FrameHeaderDevices, time: number, focalLength?: number): FrameHeaderFacts {
	const pointing = mount?.connected && mount.hasEquatorialCoordinate ? equatorialToJ2000(mount.equatorialCoordinate.rightAscension, mount.equatorialCoordinate.declination, timeUnix(time / 1000)) : undefined
	const site = mount?.connected && mount.hasGeographicCoordinate ? mount.geographicCoordinate : undefined

	return {
		...(object && { object }),
		...(filter !== undefined && { filter }),
		...(pointing && { rightAscension: normalizeAngle(pointing[0]), declination: pointing[1] }),
		...(mount?.connected && (mount.pierSide === 'EAST' || mount.pierSide === 'WEST') && { pierSide: mount.pierSide }),
		...(site && { siteLatitude: site.latitude, siteLongitude: site.longitude, siteElevation: site.elevation }),
		...(focuser?.connected && { focuserPosition: focuser.position.value, ...(focuser.hasThermometer && { focuserTemperature: focuser.temperature }) }),
		...(rotator?.connected && { rotatorAngle: rotator.angle.value }),
		...(focalLength !== undefined && { focalLength }),
	}
}

// Returns the header cards of a frame's facts, in the formats and units of the toolkit's Alpaca header.
export function frameHeaderCards(facts: FrameHeaderFacts): FitsHeaderCard[] {
	const cards: FitsHeaderCard[] = []
	const add = (key: string, value: string | number | undefined) => value !== undefined && cards.push([key, value])

	add('OBJECT', facts.object)
	add('FILTER', facts.filter)

	if (facts.rightAscension !== undefined && facts.declination !== undefined) {
		add('OBJCTRA', formatRA(facts.rightAscension))
		add('OBJCTDEC', formatDEC(facts.declination))
		add('RA', toDeg(facts.rightAscension))
		add('DEC', toDeg(facts.declination))
		add('EQUINOX', 2000)
	}

	add('PIERSIDE', facts.pierSide)
	add('SITELAT', facts.siteLatitude === undefined ? undefined : toDeg(facts.siteLatitude))
	add('SITELONG', facts.siteLongitude === undefined ? undefined : toDeg(facts.siteLongitude))
	add('SITEELEV', facts.siteElevation === undefined ? undefined : toMeter(facts.siteElevation))
	add('FOCUSPOS', facts.focuserPosition)
	add('FOCUSTEM', facts.focuserTemperature)
	add('ROTATANG', facts.rotatorAngle)
	add('FOCALLEN', facts.focalLength)
	return cards
}

// Bytes of a frame to write, and whether its header carries the facts.
export interface CompletedFrame {
	// Parts to write one after the other (writeFrameExclusively): the completed header and a view of the pixels of the bytes
	// the driver sent, which are never copied, or those bytes alone when they could not be completed. They share the memory
	// of the bytes the driver sent, which must stay unchanged until they were written.
	readonly parts: readonly Buffer[]
	// Whether the facts were added; false when the payload is not a FITS or XISF file the toolkit completes (compressed,
	// unknown layout, corrupt) or the completion failed, and the bytes the driver sent are kept.
	readonly completed: boolean
}

// Completes the header of a frame's bytes with its facts: absent keywords are added, OBJECT replaced when the facts name
// one. Never throws: a frame is never lost to its header.
export function completeFrameHeader(data: Buffer, facts: FrameHeaderFacts): CompletedFrame {
	const cards = frameHeaderCards(facts)
	if (cards.length === 0) return { parts: [data], completed: true }
	const options = { replace: facts.object ? ['OBJECT'] : [] }

	try {
		const completed = completeFitsHeader(data, cards, options) ?? completeXisfHeader(data, cards, options)
		return completed ? { parts: [completed.header, completed.body], completed: true } : { parts: [data], completed: false }
	} catch (error) {
		console.warn('the header of a frame cannot be completed:', error)
		return { parts: [data], completed: false }
	}
}
