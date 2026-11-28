import type { SaveFormat } from 'api'
import { useState } from 'react'
import { useSnapshot } from 'valtio'
import { FileExplorerModal } from '../files/FileExplorerModal'
import { formatSentence } from '../format'
import { activeProfile, profileState, setLastSaveDirectory } from '../profile/profile'
import { Button } from '../ui/Button'
import { Modal, ModalActions } from '../ui/Modal'
import { documentPath, type ImageDocument, imagesState, SAVE_EXTENSIONS, saveFileName, saveImage } from './images'

// Save of a copy of an image document to a file of the server in a format chosen beforehand: a file chooser in save
// mode listing the files of that format, whose chosen name gets the format's extension unless it already has one of
// it, then a confirmation before replacing an existing file. The dialog stays open with the failure when the save
// fails, so it can be retried; it reports success only once the server confirms the write. It starts in the folder the
// profile saved to last, which only a confirmed write changes, then that of the document, then the one images were
// opened from last.

// Returns the folder of a server path, or undefined when it has none.
function directoryOf(path: string | undefined): string | undefined {
	if (path === undefined) return undefined
	const index = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
	return index > 0 ? path.slice(0, index) : undefined
}

// Labels of the save formats, in the dialog title.
const FORMAT_LABELS: Readonly<Record<SaveFormat, string>> = { fits: 'FITS', xisf: 'XISF', jpeg: 'JPEG' }

// Props of the dialog that saves an image on the server.
export interface SaveImageModalProps {
	// Document to save; the modal is hidden when absent.
	readonly document?: ImageDocument
	// Format of the file written.
	readonly format: SaveFormat
	// Hides the modal, once the document is saved or without saving.
	readonly onClose: () => void
}

// Existing file waiting for the confirmation to replace it.
interface ReplacedFile {
	// Path of the file.
	readonly path: string
	// Folder it was chosen in.
	readonly directory: string
}

// Save dialog of a document.
export function SaveImageModal({ document, format, onClose }: SaveImageModalProps) {
	const profiles = useSnapshot(profileState)
	const [busy, setBusy] = useState(false)
	const [message, setMessage] = useState<string>()
	const [replacing, setReplacing] = useState<ReplacedFile>()
	const { lastSaveDirectory, lastImageDirectory } = activeProfile(profiles).settings

	// Saves the document to path, chosen in directory, replacing an existing file only with overwrite.
	async function save(path: string, directory: string, overwrite: boolean) {
		if (!document) return
		const target = saveFileName(path, format)
		setBusy(true)
		setMessage(undefined)
		const outcome = await saveImage(imagesState, document.key, target, format, overwrite)
		setBusy(false)

		if (outcome.status === 'exists') setReplacing({ path: target, directory })
		else if (outcome.status === 'failed') setMessage(formatSentence(outcome.error))
		else {
			setLastSaveDirectory(profileState, directory)
			close()
		}
	}

	function close() {
		setMessage(undefined)
		setReplacing(undefined)
		onClose()
	}

	return (
		<>
			<FileExplorerModal
				open={!!document && !replacing}
				mode="save"
				title={`Save as ${FORMAT_LABELS[format]}`}
				defaultName={document ? saveFileName(document.name, format) : ''}
				initialPath={lastSaveDirectory ?? directoryOf(document && documentPath(document)) ?? lastImageDirectory}
				extensions={SAVE_EXTENSIONS[format]}
				busy={busy}
				message={message}
				onClose={close}
				onChoose={(path, directory) => void save(path, directory, false)}
			/>
			<Modal open={!!replacing} onClose={() => setReplacing(undefined)} title="Replace file?" className="max-w-md">
				<p className="m-0 text-sm break-all">{replacing?.path} already exists. Replacing it overwrites its contents.</p>
				<ModalActions>
					<Button variant="secondary" onClick={() => setReplacing(undefined)}>
						Cancel
					</Button>
					<Button
						disabled={busy}
						onClick={() => {
							setReplacing(undefined)
							if (replacing) void save(replacing.path, replacing.directory, true)
						}}
					>
						Replace
					</Button>
				</ModalActions>
			</Modal>
		</>
	)
}
