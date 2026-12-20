import { ImagesWorkspace } from './ImagesWorkspace'

// The two places the shared viewer is shown, each a scope of ImagesWorkspace: Capture, the destination of the rail with
// the camera tabs, and Image Files, the Files tab of Darkroom with the files opened from the server.

// Capture: a tab for each connected camera, with its frames and its operations.
export function CaptureWorkspace() {
	return <ImagesWorkspace scope="camera" />
}

// Files tab of Darkroom: the images opened from the server, with the image tools.
export function ImageFiles() {
	return <ImagesWorkspace scope="file" />
}
