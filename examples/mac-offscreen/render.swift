// Run on macOS 13+: swift examples/mac-offscreen/render.swift <output.png>
import AppKit
import SwiftUI

@MainActor
func renderPNG<V: View>(_ view: V, size: CGSize, to url: URL) throws {
    let renderer = ImageRenderer(content: view.frame(width: size.width, height: size.height))
    renderer.proposedSize = ProposedViewSize(size)
    renderer.scale = 1
    guard let image = renderer.nsImage,
          let tiff = image.tiffRepresentation,
          let bitmap = NSBitmapImageRep(data: tiff),
          let png = bitmap.representation(using: .png, properties: [:]) else {
        throw CocoaError(.fileWriteUnknown)
    }
    try png.write(to: url)
}

struct EvidenceView: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Offscreen evidence").font(.headline)
            Text("SwiftUI view rendered at a fixed size").font(.body)
        }
        .foregroundStyle(.black)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(.white)
    }
}

guard CommandLine.arguments.count == 2 else {
    fatalError("Pass the output PNG path")
}
try await MainActor.run {
    try renderPNG(EvidenceView(), size: CGSize(width: 320, height: 120),
                  to: URL(fileURLWithPath: CommandLine.arguments[1]))
}
