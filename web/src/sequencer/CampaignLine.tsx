import type { CampaignEntry, SequencerTarget } from 'api'
import { goalAcceptedHours, goalHours } from '../campaigns/campaigns'
import { formatFixed } from '../format'
import { LinkButton } from '../ui/LinkButton'

// Campaigns of the targets of a plan of the Sequencer (web/src/campaigns): the field a target's frames would be aimed at,
// which the campaigns of the setup's camera are matched against, and the line that tells what each campaign it counts
// toward has of its goals. The plan never stores a campaign: the match is by geometry, camera, and optics.

// Returns the field a target's frames would be aimed at, keyed by its id, for a match of campaigns.
export function targetAim(target: SequencerTarget) {
	const { id, rightAscension, declination, orientation } = target
	return { key: id, rightAscension, declination, ...(orientation && { positionAngle: orientation.positionAngle, flipEquivalent: orientation.flipEquivalent }) }
}

// Line of a target's campaigns: what each one it counts toward has of its goals, or that it counts toward none with a way to create one when given; nothing while
// the matches are not known.
export function CampaignLine({ campaigns, onCreate }: { readonly campaigns?: readonly CampaignEntry[]; readonly onCreate?: () => void }) {
	if (!campaigns) return null

	return (
		<p className="m-0 flex flex-wrap items-center gap-x-2 text-sm leading-5 text-ink-300 tabular-nums">
			{campaigns.length > 0 ? (
				<span className="text-ink-200">
					{`Counts toward ${campaigns
						.map((campaign) => {
							const goal = goalHours(campaign)
							return goal > 0 ? `${campaign.name}: ${formatFixed(goalAcceptedHours(campaign, campaign.summary), 1)} of ${formatFixed(goal, 1)} h` : `${campaign.name}: ${formatFixed(campaign.summary.seconds / 3600, 1)} h`
						})
						.join(' · ')}`}
				</span>
			) : (
				<>
					<span>Counts toward no campaign.</span>
					{onCreate && <LinkButton onClick={onCreate}>Create campaign</LinkButton>}
				</>
			)}
		</p>
	)
}
