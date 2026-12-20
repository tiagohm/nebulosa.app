import type { EnclosureDeclaration, Equipment, EquipmentFields, MountLimitDeclaration, MountState } from 'api'
import type { CfaPattern } from 'nebulosa/src/imaging/model/types'
import { mountReportsNoSite } from '../equipment-control/mountSite'
import { checkEquipmentFields } from './inventory'

// Draft of the editable fields of an equipment in the Inventory, as typed in its editor or in the form of a new one, and
// its check: every field that cannot be saved, with why, so each is said under its own field.

// CFA select value of a mono sensor, which has no pattern.
export const MONO = ''

// Fields of an equipment being edited, as typed. A sensor value left blank is one not declared.
export interface Draft {
	readonly name: string
	readonly notes: string
	// Unbinned sensor width and height, in pixels, as typed.
	readonly width: string
	readonly height: string
	// Pixel size, in micrometers, as typed.
	readonly pixelSize: string
	// CFA pattern; MONO for a mono sensor or one not declared.
	readonly cfa: CfaPattern | typeof MONO
	// Bits per sample of the ADC, as typed.
	readonly bits: string
	// Limits of a mount, in degrees, as typed; blank is not declared.
	readonly minimumAltitude: string
	readonly maximumAltitude: string
	readonly minimumDeclination: string
	readonly maximumDeclination: string
	// Minutes of hour angle a German mount may track past the meridian, as typed; blank is not declared.
	readonly pastMeridianMinutes: string
	// Enclosure of a dome: a dome, or a roll-off roof over the mounts of roofMounts (equipment ids).
	readonly enclosure: EnclosureKind
	readonly roofMounts: readonly string[]
	readonly archived: boolean
}

// Enclosure a dome record is: a dome, which declares nothing, or a declared roll-off roof.
export type EnclosureKind = 'dome' | EnclosureDeclaration['kind']

// Field of a draft that can hold a problem.
export type DraftField = 'name' | 'width' | 'height' | 'pixelSize' | 'bits' | MountLimitField

// Field of a draft holding a limit of a mount.
export type MountLimitField = keyof MountLimitDeclaration

// Limit fields of a draft that are angles in degrees, minimum before maximum, altitude before declination.
const MOUNT_ANGLE_FIELDS = ['minimumAltitude', 'maximumAltitude', 'minimumDeclination', 'maximumDeclination'] as const satisfies readonly MountLimitField[]

// Limit fields of a draft: the angles, then the minutes past the meridian.
export const MOUNT_LIMIT_FIELDS: readonly MountLimitField[] = [...MOUNT_ANGLE_FIELDS, 'pastMeridianMinutes']

// Range of the limit past the meridian, in minutes of hour angle: an hour before it, for a setup that collides early,
// to 4 h past it.
export const MINIMUM_PAST_MERIDIAN_MINUTES = -60
export const MAXIMUM_PAST_MERIDIAN_MINUTES = 240

// Why each field of a draft cannot be saved; a field absent is fine.
export type DraftProblems = { readonly [F in DraftField]?: string }

// Check of a draft: the fields to send when nothing is wrong, and the problem of each field.
export interface DraftCheck {
	// Fields to send; undefined while a problem remains.
	readonly fields?: EquipmentFields
	// Problem of each field.
	readonly problems: DraftProblems
}

// Returns the text of an optional number of a field: empty when absent.
export function numberText(value: number | undefined) {
	return value === undefined ? '' : `${value}`
}

// Returns the number typed in a field, a comma read as the decimal dot: undefined when blank, NaN when it is not one.
export function typedNumber(text: string) {
	const trimmed = text.trim().replace(',', '.')
	return trimmed === '' ? undefined : Number(trimmed)
}

// Returns the draft of an equipment.
export function draftOf(record: Pick<Equipment, 'name' | 'notes' | 'sensor' | 'limits' | 'enclosure' | 'archived'>): Draft {
	const { limits } = record
	return {
		name: record.name,
		notes: record.notes ?? '',
		width: numberText(record.sensor?.width),
		height: numberText(record.sensor?.height),
		pixelSize: numberText(record.sensor?.pixelSize),
		cfa: record.sensor?.cfa ?? MONO,
		bits: numberText(record.sensor?.bits),
		minimumAltitude: numberText(limits?.minimumAltitude),
		maximumAltitude: numberText(limits?.maximumAltitude),
		minimumDeclination: numberText(limits?.minimumDeclination),
		maximumDeclination: numberText(limits?.maximumDeclination),
		pastMeridianMinutes: numberText(limits?.pastMeridianMinutes),
		enclosure: record.enclosure?.kind ?? 'dome',
		roofMounts: record.enclosure?.mounts ?? [],
		archived: record.archived,
	}
}

// Draft of the editor of an equipment, with what it was taken from: the record's draft and revision. A save sends that
// revision, so the server refuses it once the record changed since, as a merge or another tab changes it.
export interface EditorDraft {
	// Fields as typed.
	readonly draft: Draft
	// Draft of the record at revision, which tells whether anything was edited.
	readonly origin: Draft
	// Revision of the record the draft was taken from.
	readonly revision: number
}

// Returns the editor draft of a record, nothing edited.
export function editorDraft(record: Parameters<typeof draftOf>[0] & Pick<Equipment, 'revision'>): EditorDraft {
	const draft = draftOf(record)
	return { draft, origin: draft, revision: record.revision }
}

// Returns the editor draft once record may have changed: taken again from a record saved under a newer revision while
// nothing was edited, else the same, so an edit is never lost and its save is refused instead of writing an older record
// back.
export function followRecord(editor: EditorDraft, record: Parameters<typeof editorDraft>[0]): EditorDraft {
	return record.revision > editor.revision && sameDraft(editor.draft, editor.origin) ? editorDraft(record) : editor
}

// Returns the draft of a new equipment named name, with nothing else declared.
export function emptyDraft(name: string): Draft {
	return { name, notes: '', width: '', height: '', pixelSize: '', cfa: MONO, bits: '', minimumAltitude: '', maximumAltitude: '', minimumDeclination: '', maximumDeclination: '', pastMeridianMinutes: '', enclosure: 'dome', roofMounts: [], archived: false }
}

// Whether two drafts hold the same fields.
export function sameDraft(a: Draft, b: Draft) {
	return (
		a.name === b.name &&
		a.notes === b.notes &&
		a.width === b.width &&
		a.height === b.height &&
		a.pixelSize === b.pixelSize &&
		a.cfa === b.cfa &&
		a.bits === b.bits &&
		a.archived === b.archived &&
		MOUNT_LIMIT_FIELDS.every((field) => a[field] === b[field]) &&
		a.enclosure === b.enclosure &&
		a.roofMounts.length === b.roofMounts.length &&
		a.roofMounts.every((id) => b.roofMounts.includes(id))
	)
}

// Whether a draft declares no sensor value at all, its CFA included.
export function sensorBlank(draft: Draft) {
	return draft.width.trim() === '' && draft.height.trim() === '' && draft.pixelSize.trim() === '' && draft.bits.trim() === '' && draft.cfa === MONO
}

// Returns the problem of a whole number of pixels typed (width or height), undefined when blank or valid.
function pixelsProblem(value: number | undefined) {
	return value === undefined || (Number.isInteger(value) && value > 0) ? undefined : 'Enter a whole number of pixels above 0'
}

// Checks a draft of the equipment of id (an id no equipment has for a new one) against the names of the inventory. The
// name must be non-blank and unique without regard to case. A camera declares its sensor by width and height together,
// whole pixels above 0; its pixel size, when given, is above 0 µm, and its bit depth a whole 1 to 32 bits. A mount
// declares each limit apart, an angle from −90° to 90° with a minimum at most its maximum, and the limit past the meridian
// from MINIMUM_PAST_MERIDIAN_MINUTES to MAXIMUM_PAST_MERIDIAN_MINUTES minutes. Every field that is wrong gets its problem, not only the first.
export function checkDraft(equipment: readonly Pick<Equipment, 'id' | 'name'>[], id: string, draft: Draft, camera: boolean, mount: boolean = false, dome: boolean = false): DraftCheck {
	const problems: { [F in DraftField]?: string } = {}
	const name = draft.name.trim()
	const clash = name && equipment.find((entry) => entry.id !== id && entry.name.toLowerCase() === name.toLowerCase())
	if (!name) problems.name = 'Enter a name'
	else if (clash) problems.name = `Another equipment is named ${clash.name}`

	const width = typedNumber(draft.width)
	const height = typedNumber(draft.height)
	const pixelSize = typedNumber(draft.pixelSize)
	const bits = typedNumber(draft.bits)
	const declared = camera && !sensorBlank(draft)

	if (declared) {
		problems.width = width === undefined ? 'Enter the width to declare the sensor, or clear every sensor value' : pixelsProblem(width)
		problems.height = height === undefined ? 'Enter the height to declare the sensor, or clear every sensor value' : pixelsProblem(height)
		if (pixelSize !== undefined && !(Number.isFinite(pixelSize) && pixelSize > 0)) problems.pixelSize = 'Enter a pixel size above 0 µm'
		if (bits !== undefined && !(Number.isInteger(bits) && bits >= 1 && bits <= 32)) problems.bits = 'Enter a whole bit depth from 1 to 32'
	}

	const limits: Partial<Record<MountLimitField, number>> = {}

	if (mount) {
		for (const field of MOUNT_ANGLE_FIELDS) {
			const value = typedNumber(draft[field])
			if (value === undefined) continue
			if (Number.isFinite(value) && value >= -90 && value <= 90) limits[field] = value
			else problems[field] = 'Enter an angle from −90° to 90°'
		}

		const pastMeridian = typedNumber(draft.pastMeridianMinutes)
		if (pastMeridian !== undefined && Number.isFinite(pastMeridian) && pastMeridian >= MINIMUM_PAST_MERIDIAN_MINUTES && pastMeridian <= MAXIMUM_PAST_MERIDIAN_MINUTES) limits.pastMeridianMinutes = pastMeridian
		else if (pastMeridian !== undefined) problems.pastMeridianMinutes = `Enter minutes from ${MINIMUM_PAST_MERIDIAN_MINUTES} to ${MAXIMUM_PAST_MERIDIAN_MINUTES}`

		if (limits.minimumAltitude !== undefined && limits.maximumAltitude !== undefined && limits.minimumAltitude > limits.maximumAltitude) problems.maximumAltitude = 'Enter a maximum at least the minimum altitude'
		if (limits.minimumDeclination !== undefined && limits.maximumDeclination !== undefined && limits.minimumDeclination > limits.maximumDeclination) problems.maximumDeclination = 'Enter a maximum at least the minimum declination'
	}

	if (Object.values(problems).some((problem) => problem !== undefined)) return { problems }
	const sensor = declared && width !== undefined && height !== undefined ? { width, height, ...(pixelSize !== undefined && { pixelSize }), ...(draft.cfa !== MONO && { cfa: draft.cfa }), ...(bits !== undefined && { bits }) } : undefined
	const declaredLimits = Object.keys(limits).length > 0 ? limits : undefined
	const enclosure: EnclosureDeclaration | undefined = dome && draft.enclosure === 'rollOffRoof' ? { kind: 'rollOffRoof', mounts: [...draft.roofMounts] } : undefined
	const check = checkEquipmentFields({ equipment }, id, { name: draft.name, notes: draft.notes, ...(sensor && { sensor }), ...(declaredLimits && { limits: declaredLimits }), ...(enclosure && { enclosure }), archived: draft.archived })
	if (check.ok) return { fields: check.fields, problems: {} }
	return { problems: check.reason === 'sensor' ? { width: 'A sensor value is out of range' } : { name: check.reason === 'name' ? 'Enter a name' : 'Another equipment has this name' } }
}

// Returns why the limit past the meridian is not judged for a mount, from the state it reports: it is judged only for a
// German equatorial mount that reports its pier side. Undefined when it is, or nothing is reported.
export function pastMeridianSkipped(name: string, state: Pick<MountState, 'mountType' | 'hasPierSide' | 'site'> | undefined): string | undefined {
	if (!state) return undefined
	if (state.mountType !== 'EQ_GEM') return `${name} does not report a German equatorial mount, so the limit past the meridian is not judged for it.`
	if (!state.hasPierSide) return `${name} reports no pier side, so the limit past the meridian is not judged for it.`
	// A site at latitude and longitude 0 is one the driver never reported, as the server reads it.
	if (mountReportsNoSite(state)) return `${name} reports no site, so the limit past the meridian is not judged for it.`
	return undefined
}

// Returns the first problem of a check, in field order, or undefined.
export function firstProblem(problems: DraftProblems) {
	return problems.name ?? problems.width ?? problems.height ?? problems.pixelSize ?? problems.bits ?? problems.minimumAltitude ?? problems.maximumAltitude ?? problems.minimumDeclination ?? problems.maximumDeclination ?? problems.pastMeridianMinutes
}
