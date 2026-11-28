import { cn } from 'cn'
import type { ReactNode } from 'react'
import { useSnapshot } from 'valtio'
import { targetCenteringRuntime } from '../camera/targetcentering'
import { framingAngle, sendToTargetCentering, targetCenteringHandoffBlocker } from '../camera/targetcentering.handoff'
import { EquipmentSetupButton } from '../equipment/EquipmentSetupButton'
import { useRoleDevice } from '../equipment/useEquipment'
import { formatFixed } from '../format'
import { isFraming } from '../framing/geometry'
import { fieldSummary } from '../framing/OpticsFields'
import { frameSwatch } from '../framing/palette'
import { isSetupFraming, missingCameraName, type ResolvedFraming } from '../framing/resolve'
import { imagesState } from '../images/images'
import { catalogTarget } from '../platesolving/measurement'
import { profileState, setFramingShownInSky, setFramingVisible } from '../profile/profile'
import type { SkyFramingSettings } from '../profile/schema'
import { CollapsibleSection } from '../shell/CollapsibleSection'
import { showFraming } from '../tools/framing/framing'
import { Button } from '../ui/Button'
import { Checkbox } from '../ui/Checkbox'
import { LinkButton } from '../ui/LinkButton'
import { Notice } from '../ui/Notice'
import { planetariumState } from './planetarium'
import { skyState } from './sky'

// Framing panel of the Sky workspace: whether the fields of view are drawn around the selected object and, in words, why
// none can be seen (no selection, below the horizon, too small at the zoom shown, none turned on); then the framings of
// the Equipment Setup and the saved framings of the Framing tool, each in its colour with its field, which are drawn
// unless hidden. A framing without a field has no switch, only what it needs and where to complete it. It only shows
// them: framings are created and edited in the Framing tool, the setup's in the Equipment Setup, and which are shown is
// view state of the profile. A saved framing can also send the selected object with its rotation to the Target Centering
// of the Main Camera, which only fills that form.

// Classes of the panel's commands: 44 px touch targets on a coarse pointer, as at the telescope.
const TOUCH_CLASS = 'pointer-coarse:min-h-[44px]'

// Classes of a framing's link commands: at least 44 px square on a coarse pointer, the label kept on the left.
const LINK_TOUCH_CLASS = 'text-left pointer-coarse:min-h-[44px] pointer-coarse:min-w-[44px]'

// Indent that lines up a framing's details and name with the label of its checkbox: the 12.25 px box and the 7 px gap.
const ROW_INDENT = 'pl-5.5'

// Object the fields of view are drawn around.
export interface FramingTarget {
	// Name of the selected object.
	readonly name: string
	// Whether it is below the local horizon at the instant shown, so its fields of view are not drawn.
	readonly belowHorizon: boolean
}

// Props of the panel.
export interface FramingPanelProps {
	// Framings resolved for the tab, the Equipment Setup's first, each with its colour.
	readonly framings: readonly ResolvedFraming[]
	// Which framings the profile draws; absent before the first change.
	readonly framing?: Readonly<SkyFramingSettings>
	// Selected object with a position the fields of view can be drawn at; absent while there is none.
	readonly target?: FramingTarget
	// Opens the Framing tool centered on the selected object; absent while its position is not known.
	readonly onOpenFraming?: () => void
}

// Framing panel.
export function FramingPanel({ framings, framing, target, onOpenFraming }: FramingPanelProps) {
	const visible = framing?.visible ?? false
	const hidden = framing?.hidden ?? []
	const sky = useSnapshot(skyState)
	const images = useSnapshot(imagesState)
	const centering = useSnapshot(targetCenteringRuntime)
	const { framingsSmall } = useSnapshot(planetariumState)
	const mainCamera = useRoleDevice('MAIN_CAMERA').device
	const camera = mainCamera && { connectionId: mainCamera.connectionId, deviceId: mainCamera.id }
	const catalog = catalogTarget(sky.selection)
	// Why Center Here cannot fill the form: the selection has no catalog position, or the Main Camera cannot take it.
	const centerBlocker = typeof catalog === 'string' ? catalog : targetCenteringHandoffBlocker(images.documents, centering, camera)
	const setup = framings.filter((each) => isSetupFraming(each.id))
	const saved = framings.filter((each) => !isSetupFraming(each.id))
	// Whether a framing is drawn when the fields of view are: it has a field and is not hidden.
	const turnedOn = (each: ResolvedFraming) => isFraming(each.field) && !hidden.includes(each.id)
	const drawn = framings.filter(turnedOn).length
	// Whether a framing of the Equipment Setup lacks its field, so its section offers the Equipment Setup.
	const setupIncomplete = setup.some((each) => !isFraming(each.field))

	// Sends the selected object, with the rotation of a framing as its orientation, to the Main Camera's Target Centering.
	function centerHere(each: ResolvedFraming) {
		if (!camera || typeof catalog === 'string' || catalog.source !== 'sky') return
		sendToTargetCentering(camera, { rightAscension: catalog.rightAscension, declination: catalog.declination, label: catalog.name, oriented: true, positionAngle: framingAngle(each.optics.rotation), orientationSource: `framing ${each.name}` })
	}

	// Collapsed summary of a group of framings: how many it draws, or Off while no field of view is drawn.
	function groupSummary(group: readonly ResolvedFraming[]) {
		return visible ? `${group.filter(turnedOn).length} of ${group.length} shown` : 'Off'
	}

	// Row of a framing, with its commands under it.
	function row(each: ResolvedFraming, actions?: ReactNode) {
		return <FramingRow key={each.id} framing={each} visible={visible} shown={!hidden.includes(each.id)} actions={actions} />
	}

	return (
		<>
			<CollapsibleSection id="sky.framing.display" title="Fields of View" summary={visible ? (target ? `Around ${target.name}` : 'On') : 'Off'}>
				<Checkbox label="Show fields of view" checked={visible} onChange={(next) => setFramingVisible(profileState, next)} className={TOUCH_CLASS} />
				{visible && <Notice>{drawingState(target, drawn, framingsSmall === true)}</Notice>}
				<div>
					{onOpenFraming ? (
						<Button variant="secondary" className={TOUCH_CLASS} title={target && `Open the Framing tool centered on ${target.name}`} onClick={onOpenFraming}>
							Open in Framing
						</Button>
					) : (
						<Button variant="secondary" className={TOUCH_CLASS} onClick={() => showFraming(saved[0]?.id ?? framings[0].id)}>
							Open Framing
						</Button>
					)}
				</div>
			</CollapsibleSection>
			<CollapsibleSection id="sky.framing.setup" title="Equipment Setup" summary={groupSummary(setup)}>
				<ul className="m-0 flex list-none flex-col gap-2 p-0">{setup.map((each) => row(each))}</ul>
				{setupIncomplete && <EquipmentSetupButton />}
			</CollapsibleSection>
			<CollapsibleSection id="sky.framing.framings" title="Saved Framings" summary={groupSummary(saved)}>
				{saved.length === 0 ? (
					<Notice>No framing is saved yet. Framings are created in the Framing tool, from a telescope, a camera, and a rotation.</Notice>
				) : (
					<>
						{centerBlocker !== undefined && <Notice>Center Here: {centerBlocker}</Notice>}
						{typeof catalog !== 'string' && !camera && !setupIncomplete && <EquipmentSetupButton />}
						<ul className="m-0 flex list-none flex-col gap-2 p-0">
							{saved.map((each) =>
								row(
									each,
									<>
										{isFraming(each.field) && (
											<LinkButton
												className={LINK_TOUCH_CLASS}
												disabled={centerBlocker !== undefined}
												title={centerBlocker ?? `Fill the Target Centering of ${mainCamera?.name ?? 'the Main Camera'} with the selected object at PA ${formatFixed(each.optics.rotation, 1)}°`}
												onClick={() => centerHere(each)}
											>
												Center Here
											</LinkButton>
										)}
										<LinkButton className={LINK_TOUCH_CLASS} title={`Edit ${each.name} in the Framing tool`} onClick={() => showFraming(each.id)}>
											Edit
										</LinkButton>
									</>,
								),
							)}
						</ul>
					</>
				)}
			</CollapsibleSection>
		</>
	)
}

// Returns, while the fields of view are shown, what the map draws around the target (drawn: the framings turned on that
// have a field; small: whether every field drawn is too small to see at the zoom shown), or why it draws nothing.
function drawingState(target: FramingTarget | undefined, drawn: number, small: boolean) {
	if (!target) return 'Select an object on the map or in the search to draw the fields of view around it.'
	if (target.belowHorizon) return `${target.name} is below the horizon at the time shown, so its fields of view are not drawn.`
	if (drawn === 0) return 'No framing below is drawn: turn one on, or complete its optics.'
	if (small) return `The fields of view around ${target.name} are too small to see at this zoom; zoom in on it.`
	return `Drawn around ${target.name}.`
}

// Props of a framing row.
interface FramingRowProps {
	// Framing shown.
	readonly framing: ResolvedFraming
	// Whether the fields of view are drawn at all.
	readonly visible: boolean
	// Whether the profile draws this framing.
	readonly shown: boolean
	// Commands on the framing, shown under its field.
	readonly actions?: ReactNode
}

// Row of a framing: a switch with its name and colour, or only its name for a framing without a field, its field size,
// image scale, and rotation or what it needs, and its commands.
function FramingRow({ framing, visible, shown, actions }: FramingRowProps) {
	const drawable = isFraming(framing.field)
	const summary = fieldSummary(framing.field, missingCameraName(framing.camera))

	return (
		<li className="flex flex-col">
			<div className="flex items-center gap-2">
				{drawable ? (
					<Checkbox label={framing.name} checked={shown} disabled={!visible} title={visible ? undefined : 'Turn on Show fields of view to draw it.'} onChange={(next) => setFramingShownInSky(profileState, framing.id, next)} className={cn('min-w-0 flex-1 wrap-anywhere', TOUCH_CLASS)} />
				) : (
					<span className={cn('min-w-0 flex-1 text-sm leading-5 text-ink-300 wrap-anywhere', ROW_INDENT)}>{framing.name}</span>
				)}
				<span className={cn('size-2.5 flex-none rounded-full', frameSwatch(framing.color), !(visible && shown && drawable) && 'opacity-40')} />
			</div>
			<p className={cn('m-0 text-xs leading-5 text-ink-300 tabular-nums', ROW_INDENT)}>{drawable ? `${summary} · PA ${formatFixed(framing.optics.rotation, 1)}°` : summary}</p>
			{actions && <div className={cn('flex items-center gap-4 text-xs', ROW_INDENT)}>{actions}</div>}
		</li>
	)
}
