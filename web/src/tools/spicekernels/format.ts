import type { SpiceKernelJob, SpiceKernelReadiness, SpiceKernelSourceKind, SpiceKernelSummary, SpiceSegmentUsage } from 'api'
import { formatDate, formatDateTime, MISSING } from '../../format'
import type { StatusTone } from '../../ui/StatusBadge'

// Display formats of the SPICE Kernel Library tool: NAIF body names, including the small bodies the library's own kernels
// name, segment epochs, signed values, and the labels and tones of readiness, sources, and job states.

// Names of the NAIF codes the SPK files of the library usually hold: the barycenters, the Sun, the planets, the Moon,
// and the named moons of the curated satellite kernels but the irregular moons of Saturn and most provisional ones.
const NAIF_NAMES: Readonly<Record<number, string>> = {
	0: 'Solar system barycenter',
	1: 'Mercury barycenter',
	2: 'Venus barycenter',
	3: 'Earth-Moon barycenter',
	4: 'Mars barycenter',
	5: 'Jupiter barycenter',
	6: 'Saturn barycenter',
	7: 'Uranus barycenter',
	8: 'Neptune barycenter',
	9: 'Pluto barycenter',
	10: 'Sun',
	199: 'Mercury',
	299: 'Venus',
	301: 'Moon',
	399: 'Earth',
	401: 'Phobos',
	402: 'Deimos',
	499: 'Mars',
	501: 'Io',
	502: 'Europa',
	503: 'Ganymede',
	504: 'Callisto',
	505: 'Amalthea',
	506: 'Himalia',
	507: 'Elara',
	508: 'Pasiphae',
	509: 'Sinope',
	510: 'Lysithea',
	511: 'Carme',
	512: 'Ananke',
	513: 'Leda',
	514: 'Thebe',
	515: 'Adrastea',
	516: 'Metis',
	599: 'Jupiter',
	601: 'Mimas',
	602: 'Enceladus',
	603: 'Tethys',
	604: 'Dione',
	605: 'Rhea',
	606: 'Titan',
	607: 'Hyperion',
	608: 'Iapetus',
	609: 'Phoebe',
	610: 'Janus',
	611: 'Epimetheus',
	612: 'Helene',
	613: 'Telesto',
	614: 'Calypso',
	615: 'Atlas',
	616: 'Prometheus',
	617: 'Pandora',
	618: 'Pan',
	632: 'Methone',
	633: 'Pallene',
	634: 'Polydeuces',
	635: 'Daphnis',
	649: 'Anthe',
	653: 'Aegaeon',
	699: 'Saturn',
	65304: 'S/2009 S 2',
	701: 'Ariel',
	702: 'Umbriel',
	703: 'Titania',
	704: 'Oberon',
	705: 'Miranda',
	706: 'Cordelia',
	707: 'Ophelia',
	708: 'Bianca',
	709: 'Cressida',
	710: 'Desdemona',
	711: 'Juliet',
	712: 'Portia',
	713: 'Rosalind',
	714: 'Belinda',
	715: 'Puck',
	716: 'Caliban',
	717: 'Sycorax',
	718: 'Prospero',
	719: 'Setebos',
	720: 'Stephano',
	721: 'Trinculo',
	722: 'Francisco',
	723: 'Margaret',
	724: 'Ferdinand',
	725: 'Perdita',
	726: 'Mab',
	727: 'Cupid',
	799: 'Uranus',
	801: 'Triton',
	802: 'Nereid',
	803: 'Naiad',
	804: 'Thalassa',
	805: 'Despina',
	806: 'Galatea',
	807: 'Larissa',
	808: 'Proteus',
	809: 'Halimede',
	810: 'Psamathe',
	811: 'Sao',
	812: 'Laomedeia',
	813: 'Neso',
	814: 'Hippocamp',
	899: 'Neptune',
	901: 'Charon',
	902: 'Nix',
	903: 'Hydra',
	904: 'Kerberos',
	905: 'Styx',
	999: 'Pluto',
}

// Instant of TDB 0 s past J2000 (2000-01-01 12:00:00 TDB) in Unix milliseconds (UTC): 2000-01-01T11:58:55.816Z.
const J2000_UNIX_MS = Date.UTC(2000, 0, 1, 11, 58, 55, 816)

// Names of small bodies by NAIF code, as the kernels of the library name them: every asteroid of an element import, and
// the body of a Horizons or MPC kernel, whose name ends with its SPK-ID in parentheses.
export type BodyNames = ReadonlyMap<number, string>

// Names the kernels of the library give their small bodies; a body of the fixed NAIF names keeps that name.
export function bodyNames(kernels: readonly Pick<SpiceKernelSummary, 'name' | 'sourceKind' | 'targets' | 'targetNames'>[]): BodyNames {
	const names = new Map<number, string>()

	for (const kernel of kernels) {
		for (const [code, name] of Object.entries(kernel.targetNames ?? {})) names.set(Number(code), name)

		if ((kernel.sourceKind === 'horizons' || kernel.sourceKind === 'mpc') && kernel.targets.length === 1) {
			const [code] = kernel.targets
			const suffix = ` (${code})`
			if (kernel.name.endsWith(suffix) && kernel.name.length > suffix.length) names.set(code, kernel.name.slice(0, -suffix.length))
		}
	}

	return names
}

// Name of a NAIF code with the code, such as "Earth (399)" or "1 Ceres (A801 AA) (20000001)" when the library names it,
// or the code alone when unnamed.
export function naifName(code: number, names?: BodyNames) {
	const name = NAIF_NAMES[code] ?? names?.get(code)
	return name ? `${name} (${code})` : `${code}`
}

// Text of a signed number with the minus sign (U+2212) instead of a hyphen, as wide as the plus sign: "−5.385811 km/s".
export function withMinus(text: string) {
	return text.startsWith('-') ? `−${text.slice(1)}` : text
}

// Epoch in TDB seconds past J2000 of an instant in Unix milliseconds (UTC), under the same approximation as epochDate.
export function epochOf(time: number) {
	return (time - J2000_UNIX_MS) / 1000
}

// UTC date (YYYY-MM-DD) of an epoch in TDB seconds past J2000. The leap seconds since 2000 (under 10 s) and the TDB-TT
// difference (under 2 ms) are ignored, which never matters at the precision of a date.
export function epochDate(seconds: number) {
	return formatDate(J2000_UNIX_MS + seconds * 1000, 'UTC')
}

// Label and tone of each readiness.
export const READINESS: Readonly<Record<SpiceKernelReadiness, { readonly label: string; readonly tone: StatusTone }>> = {
	ready: { label: 'Ready', tone: 'success' },
	missingDependency: { label: 'Needs planetary kernel', tone: 'warning' },
	unsupported: { label: 'Unsupported', tone: 'warning' },
	disabled: { label: 'Disabled', tone: 'muted' },
	loading: { label: 'Loading', tone: 'active' },
	invalid: { label: 'Invalid', tone: 'danger' },
	missing: { label: 'Missing file', tone: 'danger' },
}

// Label and tone of how much of its coverage a segment is selected for.
export const USAGE: Readonly<Record<SpiceSegmentUsage, { readonly label: string; readonly tone: StatusTone }>> = {
	full: { label: 'Used', tone: 'success' },
	partial: { label: 'Partly used', tone: 'neutral' },
	never: { label: 'Never used', tone: 'muted' },
}

// UTC date and time (YYYY-MM-DD HH:MM) of an epoch in TDB seconds past J2000, to the minute, under the same
// approximation as epochDate.
export function epochDateTime(seconds: number) {
	return formatDateTime(J2000_UNIX_MS + seconds * 1000, 'UTC', false)
}

// Label of each source.
export const SOURCE_LABELS: Readonly<Record<SpiceKernelSourceKind, string>> = { naif: 'NASA/JPL', horizons: 'Horizons', mpc: 'MPC orbit', elements: 'MPC elements', import: 'Upload' }

// Label of each job state.
export const JOB_STATE_LABELS: Readonly<Record<SpiceKernelJob['state'], string>> = {
	queued: 'Queued',
	running: 'Transferring',
	validating: 'Validating',
	publishing: 'Publishing',
	completed: 'Completed',
	failed: 'Failed',
	cancelled: 'Cancelled',
}

// Name of a kernel by its id, or the id when the library no longer has it.
export function kernelName(kernels: readonly SpiceKernelSummary[], id: string) {
	return kernels.find((e) => e.id === id)?.name ?? id
}
