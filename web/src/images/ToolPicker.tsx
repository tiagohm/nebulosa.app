import { cn } from 'cn'
import { Fragment, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../ui/Icon'
import { Popover } from '../ui/Popover'
import { SectionHeading } from '../ui/SectionHeading'
import { IMAGE_TOOL_DEFINITIONS, type ImageToolId, imageToolUnavailable, toolPickerLayout, type ToolPickerSection, toolPickerSections } from './tools'

// Tool picker of the viewer's header: the tools of the active document by their short names, under the heading of their
// section (Align, Capture, Calibrate, Analyze), so no tool is an icon to decode. With room, a camera tab shows a button
// for each camera operation and a menu of the image tools; with less, a menu button for each section, which names the
// selected tool when it holds it; on a phone, one menu button with every section. A file shows a button for each image
// tool. The picker takes the width the header leaves it and chooses its layout whenever that width changes
// (toolPickerLayout). A tool whose operation runs on the camera of the tab carries a dot and the word Running, in its
// tooltip and in the menus, whatever tool is selected. Choosing a tool never starts or stops an operation.

// Props of the tool picker of the viewer workspace.
export interface ToolPickerProps {
	// Tools of the active document, in tool picker order.
	readonly tools: readonly ImageToolId[]
	// Tool shown by the active document.
	readonly selected: ImageToolId
	// Whether no tool can be selected, as when no document is open.
	readonly disabled?: boolean
	// Tools whose operation runs on the camera of the active tab.
	readonly running?: ReadonlySet<ImageToolId>
	// Called with the tool chosen.
	readonly onSelect: (id: ImageToolId) => void
}

// Classes of a text button of the picker: a tool or the button of a menu.
const PICKER_BUTTON =
	'flex h-6 flex-none cursor-pointer items-center gap-1 rounded-sm border-0 px-1.5 text-sm whitespace-nowrap transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-transparent disabled:text-ink-300 motion-reduce:transition-none'

// Classes of a button of the picker by whether it shows the selected tool.
function pickerButtonClassName(pressed: boolean): string {
	return cn(PICKER_BUTTON, pressed ? 'bg-accent-subtle text-accent' : 'bg-transparent text-ink-200 hover:bg-base-300/70 hover:text-ink-100')
}

// Returns the tooltip of a tool's button or entry: its name, that its operation runs, and why it cannot be selected
// when it cannot.
function toolTitle(id: ImageToolId, running: boolean): string {
	const reason = imageToolUnavailable(id)
	const name = running ? `${IMAGE_TOOL_DEFINITIONS[id].label} · Running` : IMAGE_TOOL_DEFINITIONS[id].label
	return reason ? `${name} (${reason})` : name
}

// Dot of a tool whose operation runs; its word is in the tooltip and in the menus.
function RunningDot() {
	return <span className="size-1.5 flex-none rounded-full bg-info" />
}

// Labelled tool picker of the viewer's header.
export function ToolPicker({ tools, selected, disabled = false, running, onSelect }: ToolPickerProps) {
	const ref = useRef<HTMLDivElement>(null)
	const [width, setWidth] = useState<number>()

	// Measured before paint, so the picker never shows buttons it has no room for.
	useLayoutEffect(() => {
		const element = ref.current
		if (!element) return
		setWidth(element.clientWidth)
		const observer = new ResizeObserver(() => setWidth(element.clientWidth))
		observer.observe(element)
		return () => observer.disconnect()
	}, [])

	const sections = toolPickerSections(tools)
	const layout = width === undefined ? 'single' : toolPickerLayout(width, sections)
	const shared = { selected, disabled, running, onSelect }

	return (
		<div ref={ref} className="flex min-w-0 flex-1 items-center overflow-hidden">
			{layout === 'single' ? (
				<ToolMenu label="Tool" text={IMAGE_TOOL_DEFINITIONS[selected].short} sections={sections} marked={tools.some((id) => running?.has(id))} {...shared} />
			) : layout === 'groups' ? (
				<div className="flex items-center gap-1">
					{sections.map((section) => {
						const holds = section.tools.includes(selected)
						return <ToolMenu key={section.id} label={section.label} text={holds ? `${section.label}: ${IMAGE_TOOL_DEFINITIONS[selected].short}` : section.label} sections={[section]} marked={section.tools.some((id) => running?.has(id))} {...shared} />
					})}
				</div>
			) : (
				<div className="flex items-end gap-2">
					{sections.map((section, index) => (
						<div key={section.id} className={cn('flex flex-none flex-col', index > 0 && 'border-l border-line-100 pl-2')}>
							<span className="px-1.5 text-xs leading-3.5 font-medium tracking-wide text-ink-300 uppercase select-none">{section.label}</span>
							<div className="flex items-center gap-px">
								{section.id === 'image' && sections.length > 1 ? (
									<ToolMenu label={section.label} text={section.tools.includes(selected) ? IMAGE_TOOL_DEFINITIONS[selected].short : 'Image tools'} sections={[section]} marked={false} {...shared} />
								) : (
									section.tools.map((id) => {
										const runs = running?.has(id) === true

										return (
											<button key={id} type="button" title={toolTitle(id, runs)} disabled={disabled || !!imageToolUnavailable(id)} onClick={() => onSelect(id)} className={pickerButtonClassName(!disabled && id === selected)}>
												{runs && <RunningDot />}
												{IMAGE_TOOL_DEFINITIONS[id].short}
											</button>
										)
									})
								)}
							</div>
						</div>
					))}
				</div>
			)}
		</div>
	)
}

// Props of a menu of the tool picker.
interface ToolMenuProps {
	// Name of the menu, its tooltip and the heading of its list.
	readonly label: string
	// Word of its button, such as the section or the selected tool.
	readonly text: string
	// Sections listed, in tool picker order; their headings are shown when there are several.
	readonly sections: readonly ToolPickerSection[]
	// Whether the button carries the dot of a running operation.
	readonly marked: boolean
	// Tool shown by the active document.
	readonly selected: ImageToolId
	// Whether no tool can be selected.
	readonly disabled: boolean
	// Tools whose operation runs on the camera of the active tab.
	readonly running?: ReadonlySet<ImageToolId>
	// Called with the tool chosen.
	readonly onSelect: (id: ImageToolId) => void
}

// Menu button of the tool picker: a section or every section, listing each tool by its full name with its icon, the
// selected one in the selection colour and a running one with the word Running. Choosing a tool closes the menu.
function ToolMenu({ label, text, sections, marked, selected, disabled, running, onSelect }: ToolMenuProps) {
	const [open, setOpen] = useState(false)
	const holds = sections.some((section) => section.tools.includes(selected))

	return (
		<Popover
			icon="more"
			label={label}
			open={open}
			onOpenChange={setOpen}
			disabled={disabled}
			trigger={(shown, toggle) => (
				<button type="button" title={label} disabled={disabled} onClick={toggle} className={pickerButtonClassName(!disabled && (holds || shown))}>
					{marked && <RunningDot />}
					{text}
					<Icon name="stepForward" className="size-3 flex-none rotate-90" />
				</button>
			)}
		>
			<div className="-mx-1 flex max-h-[70vh] flex-col overflow-y-auto">
				{sections.map((section, index) => (
					<Fragment key={section.id}>
						{sections.length > 1 && <SectionHeading className={cn('px-2 pb-1 select-none', index > 0 ? 'mt-1 border-t border-line-100 pt-2' : 'pt-1')}>{section.label}</SectionHeading>}
						{section.tools.map((id) => {
							const runs = running?.has(id) === true

							return (
								<button
									key={id}
									type="button"
									title={toolTitle(id, runs)}
									disabled={!!imageToolUnavailable(id)}
									onClick={() => {
										setOpen(false)
										onSelect(id)
									}}
									className={cn(
										'flex flex-none cursor-pointer items-center gap-2.5 rounded-sm border-0 px-2 py-1.5 text-left text-sm whitespace-nowrap transition-colors duration-150 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:bg-transparent disabled:text-ink-300 motion-reduce:transition-none',
										id === selected ? 'bg-accent-subtle text-accent' : 'bg-transparent text-ink-100 hover:bg-base-300',
									)}
								>
									<Icon name={IMAGE_TOOL_DEFINITIONS[id].icon} className={id === selected ? undefined : 'text-ink-200'} />
									<span className="flex-1">{IMAGE_TOOL_DEFINITIONS[id].label}</span>
									{runs && (
										<span className="flex flex-none items-center gap-1.5 pl-3 text-xs text-info">
											<RunningDot />
											Running
										</span>
									)}
								</button>
							)
						})}
					</Fragment>
				))}
			</div>
		</Popover>
	)
}
