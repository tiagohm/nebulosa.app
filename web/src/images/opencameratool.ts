import { navigate, routeState, toolRoute } from '../shell/route'
import { cameraTabKey } from './cameratabs'
import { imagesState, openImage, selectImage, selectImageTool } from './images'
import type { ImageToolId } from './tools'

// Opening of the shared viewer from anywhere in the app: a camera tab of Capture with one of its tools in its panel, or
// a file of the server as a document of the Files tab of Darkroom, each with its destination. It commands nothing; a
// tool only shows its settings and sessions.

// Shows a camera tab, by its key, with one of its tools in Capture, switching to it when another destination is shown;
// the route takes the camera of the tab once it is shown. An unknown key leaves the tab and the tool unchanged.
export function openCameraTab(key: string, tool: ImageToolId) {
	selectImage(imagesState, key)
	selectImageTool(imagesState, key, tool)
	navigate(routeState, { workspace: 'capture' })
}

// Shows the camera tab of a camera with one of its tools in Capture. A camera without a tab, being disconnected, leaves
// the tab and the tool unchanged.
export function openCameraTool(connectionId: string, deviceId: string, tool: ImageToolId) {
	openCameraTab(cameraTabKey(connectionId, deviceId), tool)
}

// Opens a file of the server as a document and shows it in the Files tab of Darkroom.
export function openInFiles(path: string) {
	void openImage(imagesState, path)
	navigate(routeState, toolRoute('image-files'))
}
