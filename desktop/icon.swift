// Draws desktop/icon.svg at every size macOS asks for and packs them into desktop/Orvyn.icns.
import AppKit

let art = NSImage(contentsOfFile: "desktop/icon.svg")!
let set = FileManager.default.temporaryDirectory.appendingPathComponent("Orvyn.iconset")
try? FileManager.default.removeItem(at: set)
try FileManager.default.createDirectory(at: set, withIntermediateDirectories: true)

for point in [16, 32, 128, 256, 512] {
    for scale in [1, 2] {
        let side = point * scale
        let bitmap = NSBitmapImageRep(
            bitmapDataPlanes: nil, pixelsWide: side, pixelsHigh: side, bitsPerSample: 8, samplesPerPixel: 4,
            hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0)!
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: bitmap)
        art.draw(in: NSRect(x: 0, y: 0, width: side, height: side))
        NSGraphicsContext.restoreGraphicsState()
        let name = "icon_\(point)x\(point)\(scale == 2 ? "@2x" : "").png"
        try bitmap.representation(using: .png, properties: [:])!.write(to: set.appendingPathComponent(name))
    }
}

let pack = try Process.run(URL(fileURLWithPath: "/usr/bin/iconutil"), arguments: ["-c", "icns", set.path, "-o", "desktop/Orvyn.icns"])
pack.waitUntilExit()
exit(pack.terminationStatus)
