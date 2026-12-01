-- Copy on select for the Reader: presses Cmd+C in Herdr so its own binding copies the text just
-- selected in a message. macOS twin of copy-key.ps1. Presses nothing unless Herdr is frontmost.
tell application "System Events"
	if name of first process whose frontmost is true is not "Herdr" then return "skip"
	keystroke "c" using command down
end tell
