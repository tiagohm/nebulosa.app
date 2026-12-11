import { useSnapshot } from 'valtio'
import { DependentsConfirmation } from '../connection/DependentsConfirmation'
import { formatList } from '../format'
import { cancelGuarded, confirmGuarded, deviceState } from './equipment'

// Confirmation of the disconnection of devices the server refused because work depends on them, from Equipment Setup,
// Equipment Control, or Disconnect all: shown over whatever is open, it lists that work and disconnects them anyway only
// once confirmed.
export function DeviceDisconnectConfirmation() {
	const { guarded } = useSnapshot(deviceState)
	const title = guarded ? `Disconnect ${formatList([...guarded.names])}?` : ''
	return <DependentsConfirmation open={guarded !== undefined} title={title} dependents={guarded?.dependents ?? []} onCancel={() => cancelGuarded(deviceState)} onConfirm={() => void confirmGuarded(deviceState)} />
}
