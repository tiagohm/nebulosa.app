import type { ConnectionDependent } from 'api'
import { Button } from '../ui/Button'
import { Modal, ModalActions } from '../ui/Modal'
import { dependentLabel } from './connection'

// Confirmation of a close of a connection or a disconnection of a device that the server refused because work depends on
// it: it lists that work, for every tab and profile, and goes on only once confirmed.

// Properties of the confirmation.
interface DependentsConfirmationProps {
	// Whether it is shown.
	readonly open: boolean
	// Title, naming what disconnects.
	readonly title: string
	// Work that depends on it, as the server listed it.
	readonly dependents: readonly ConnectionDependent[]
	// Forgets the refused request.
	readonly onCancel: () => void
	// Sends the request again, forced.
	readonly onConfirm: () => void
}

// Lists the work a disconnection ends, with Cancel and Disconnect anyway.
export function DependentsConfirmation({ open, title, dependents, onCancel, onConfirm }: DependentsConfirmationProps) {
	return (
		<Modal open={open} onClose={onCancel} title={title} className="max-w-md">
			<div className="flex flex-col gap-2 text-sm leading-5 text-ink-200">
				<p className="m-0">Disconnecting ends this work, started from any tab or profile:</p>
				<ul className="m-0 flex list-disc flex-col gap-1 ps-5">
					{dependents.map((dependent, index) => (
						<li key={index}>{dependentLabel(dependent)}</li>
					))}
				</ul>
			</div>
			<ModalActions>
				<Button variant="secondary" onClick={onCancel} data-autofocus>
					Cancel
				</Button>
				<Button variant="danger" onClick={onConfirm}>
					Disconnect anyway
				</Button>
			</ModalActions>
		</Modal>
	)
}
