-- The Reader's message box gets no image on paste (GPUI hands mods text only), so this saves the
-- clipboard's image as a PNG for Claude to read. macOS twin of paste-image.ps1; reads the clipboard only.
--   osascript paste-image.applescript <out.png>  ->  "image <out.png>" | "files <path>" | "none"
on run argv
	set out to item 1 of argv
	set kinds to {}
	repeat with k in (clipboard info)
		set end of kinds to item 1 of k
	end repeat
	if kinds contains «class PNGf» then
		set png to the clipboard as «class PNGf»
		do shell script "mkdir -p " & quoted form of (do shell script "dirname " & quoted form of out)
		set f to open for access (POSIX file out) with write permission
		try
			set eof f to 0
			write png to f
		end try
		close access f
		return "image " & out
	end if
	if kinds contains «class furl» then return "files " & POSIX path of (the clipboard as «class furl»)
	return "none"
end run
