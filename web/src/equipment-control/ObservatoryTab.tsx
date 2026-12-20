import { useSnapshot } from 'valtio'
import { OBSERVATORY_TOOLS, type ObservatoryToolId, observatoryTool, navigate, routeState, toolRoute } from '../shell/route'
import { useMediaQuery, WIDE_SCREEN } from '../shell/useMediaQuery'
import { EmptyState } from '../shell/WorkspaceLayout'
import { toolReadiness } from '../tools/readiness'
import { TOOL_DEFINITIONS, toolStatus } from '../tools/tools'
import { useToolReadinessContext } from '../tools/ToolsWorkspace'
import { List, ListItem } from '../ui/List'
import { Select } from '../ui/Select'
import { EquipmentHeader } from './EquipmentHeader'

// Observatory tab of Equipment: the tools that guard, follow, serve, and correct the rig (Safety, Meridian Flip, Mount
// Remote Control, the Mount Pointing Model, the Observatory Cameras, and the planned Alpaca Server), as a list and the
// view of the one chosen, which is part of the route. Each row says, by exception, what its tool lacks or that it runs,
// as the Tools catalog does for its own (readiness.ts). The views are the tools' own: this tab only frames them.

// Tools of the tab, by id, in list order.
const TOOLS: readonly ObservatoryToolId[] = OBSERVATORY_TOOLS.map((each) => each.tool)

// Observatory tab of Equipment.
export function ObservatoryTab() {
	const { route } = useSnapshot(routeState)
	const wide = useMediaQuery(WIDE_SCREEN)
	const context = useToolReadinessContext()
	const shown = route.workspace === 'equipment' ? observatoryTool(route) : TOOLS[0]
	const definition = TOOL_DEFINITIONS[shown]
	const View = definition.view
	const readiness = (id: ObservatoryToolId) => toolReadiness(id, toolStatus(TOOL_DEFINITIONS[id]) === 'planned', context)

	function show(id: ObservatoryToolId) {
		navigate(routeState, toolRoute(id))
	}

	// Line under the name of a tool in the list: what it does, led by its readiness when it has something to say.
	function description(id: ObservatoryToolId) {
		const word = readiness(id)
		return word ? `${word.label} · ${TOOL_DEFINITIONS[id].summary}` : TOOL_DEFINITIONS[id].summary
	}

	const detail = View ? <View /> : <EmptyState title={definition.label} description={readiness(shown)?.reason ?? definition.description} />

	return (
		<>
			<EquipmentHeader tab="observatory" />
			{wide ? (
				<div className="flex min-h-0 flex-1">
					<aside className="flex w-72 flex-none flex-col border-r border-line-100 bg-base-000">
						<List emptyText="No tools." className="min-h-0 flex-1 overflow-y-auto p-2">
							{TOOLS.map((id) => (
								<ListItem opens key={id} title={TOOL_DEFINITIONS[id].label} description={description(id)} selected={id === shown} onClick={() => show(id)} />
							))}
						</List>
					</aside>
					{detail}
				</div>
			) : (
				<div className="flex min-h-0 flex-1 flex-col">
					<div className="flex-none border-b border-line-100 p-3">
						<Select options={TOOLS} value={shown} format={(id) => TOOL_DEFINITIONS[id].label} onChange={show} />
					</div>
					{detail}
				</div>
			)}
		</>
	)
}
