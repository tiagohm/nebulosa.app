import { useEffect } from 'react'
import { useSnapshot } from 'valtio'
import { EquipmentSetupTab } from '../equipment/EquipmentSetupTab'
import { EQUIPMENT_TAB_LABELS, equipmentTab, OBSERVATORY_TOOLS, observatoryTool, routeState } from '../shell/route'
import { EquipmentDevicesView } from './EquipmentDevicesView'
import { ObservatoryTab } from './ObservatoryTab'

// Equipment, the destination of the rail that prepares the rig: is it ready, and how is it set up. Four tabs under one
// page header, the tab part of the route: Overview, the readiness of the rig and a tile for each device of the
// profile's roles; Devices, the manual control of every device (EquipmentDevicesView); Setup, the Equipment Setup of the
// active profile (EquipmentSetupTab); and Observatory, the tools that guard and serve the rig (ObservatoryTab). Showing
// a tab never connects, disconnects, or stops anything.

// Name of the application in the title of the page.
const APP_TITLE = 'Nebulosa'

// Equipment page.
export function EquipmentWorkspace() {
	const { route } = useSnapshot(routeState)
	const tab = route.workspace === 'equipment' ? equipmentTab(route) : 'overview'
	// What the page is named after, so tabs and history tell its places apart: the tool of the Observatory, else the tab.
	const place = tab === 'observatory' && route.workspace === 'equipment' ? OBSERVATORY_TOOLS.find((each) => each.tool === observatoryTool(route))!.label : EQUIPMENT_TAB_LABELS[tab]

	useEffect(() => {
		document.title = `${tab === 'overview' ? 'Equipment' : place} · ${APP_TITLE}`
		return () => {
			document.title = APP_TITLE
		}
	}, [tab, place])

	return <section className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">{tab === 'setup' ? <EquipmentSetupTab /> : tab === 'observatory' ? <ObservatoryTab /> : <EquipmentDevicesView tab={tab} />}</section>
}
