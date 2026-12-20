import { CollapsibleSection } from '../../shell/CollapsibleSection'

// Explanation of the Safety tool, shown collapsed at the end of its main area: how the sources are read, what a shutdown
// does, what happens once the sources read safe again, what Safety cannot see, and what arming keeps. It holds what the
// notices of the view and of Safety Policy leave out, so they stay one sentence each. Text only; it reads no state.

// Topic of the guide: its title and what it explains.
interface GuideStep {
	// Short name of the topic.
	readonly title: string
	// What Safety does about it.
	readonly text: string
}

// Topics of the guide, from reading the sources to what survives a restart.
const STEPS: readonly GuideStep[] = [
	{
		title: 'Sources',
		text: 'Safety never compares readings with limits: each source judges itself, against the limits set in its driver. The observatory reads safe only while every chosen source reads safe. A source that reads unsafe, is disconnected, stops judging, or, for a weather station, stops reporting, reads unsafe. A safety monitor or a weather station that judges its readings is chosen once it is linked to an equipment in the Inventory.',
	},
	{
		title: 'Shutdown',
		text: 'Once the sources read unsafe for the unsafe delay, Safety stops whatever holds the guarded devices (captures, guiding, Auto Focus, wizards, the Meridian Flip Executor) and shuts the observatory down in the order of Shutdown Policy. A roll-off roof, declared on the equipment of the dome in the Inventory, closes only over parked mounts and never parks. The cameras warm up to the warm target of the cooling form of the main camera, at its rate.',
	},
	{
		title: 'Safe Again',
		text: 'Nothing reopens or resumes by itself once the sources read safe for the safe delay. A step that could not run because its device was gone runs again once the device is back during the same unsafe episode.',
	},
	{
		title: 'What It Cannot See',
		text: 'A safety monitor sends its status only when it changes, so a hung driver of one is not detected: pair it with a weather station. A weather station whose driver does not re-read its sensors periodically reads stale, and so unsafe, shortly after its last report.',
	},
	{
		title: 'Arming',
		text: 'Arm guards the devices of the Equipment Setup as they are when it is pressed, with the sources checked then; a later change of either applies the next time it is armed, and a changed policy once it is applied. Safety runs on the server, so changing profile or closing this tab leaves it armed, and a restart of the server restores it once the devices it guards are back.',
	},
]

// How It Works section of the Safety tool.
export function SafetyGuide() {
	return (
		<CollapsibleSection className="p-0" id="safety.guide" title="How It Works" defaultOpen={false}>
			<ol className="m-0 grid list-none gap-x-8 gap-y-4 p-0 md:grid-cols-2">
				{STEPS.map((step, index) => (
					<li key={step.title} className="flex min-w-0 gap-3">
						<span className="flex size-6 flex-none items-center justify-center rounded-full border border-line-200 text-xs leading-4 text-ink-200 tabular-nums">{index + 1}</span>
						<div className="flex min-w-0 flex-col gap-1">
							<span className="text-sm leading-5 font-semibold text-ink-100">{step.title}</span>
							<p className="m-0 text-sm leading-5 text-ink-200">{step.text}</p>
						</div>
					</li>
				))}
			</ol>
		</CollapsibleSection>
	)
}
