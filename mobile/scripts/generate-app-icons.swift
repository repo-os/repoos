#!/usr/bin/env swift
import AppKit
import ImageIO

// Match the packaged macOS Hub AppIcon (#1306), which uses its light palette.
let cyan = NSColor(hex: 0x0678B3)
let violet = NSColor(hex: 0x6B3FC0)
let tile = NSColor(hex: 0xEEF0F6)

extension NSColor {
  convenience init(hex: UInt32) {
    self.init(
      srgbRed: CGFloat((hex >> 16) & 0xff) / 255,
      green: CGFloat((hex >> 8) & 0xff) / 255,
      blue: CGFloat(hex & 0xff) / 255,
      alpha: 1
    )
  }

  var hexRGB: String {
    guard let rgb = usingColorSpace(.sRGB) else { return "000000" }
    return String(
      format: "%02X%02X%02X",
      Int(round(rgb.redComponent * 255)),
      Int(round(rgb.greenComponent * 255)),
      Int(round(rgb.blueComponent * 255))
    )
  }
}

func icon(size: Int, insetFraction: CGFloat = 0, opaque: Bool = false) -> NSImage {
  let s = CGFloat(size)
  let inset = s * insetFraction
  let artworkSize = s - inset * 2
  let radius = artworkSize * 9 / 30
  let ringInset = artworkSize * 3 / 30
  let innerRadius = artworkSize * 6 / 30
  let outer = NSRect(x: inset, y: inset, width: artworkSize, height: artworkSize)
  let image = NSImage(size: NSSize(width: s, height: s))
  image.lockFocus()
  defer { image.unlockFocus() }

  if opaque {
    tile.setFill()
    NSRect(x: 0, y: 0, width: s, height: s).fill()
  }
  guard let context = NSGraphicsContext.current?.cgContext else { fatalError("no graphics context") }
  let outerPath = NSBezierPath(roundedRect: outer, xRadius: radius, yRadius: radius)
  context.saveGState()
  outerPath.addClip()
  let center = CGPoint(x: outer.midX, y: outer.midY)
  let start = CGFloat(200) * .pi / 180
  let steps = 720
  for index in 0..<steps {
    let t = CGFloat(index) / CGFloat(steps)
    let color = t < 0.5
      ? cyan.blended(withFraction: t * 2, of: violet) ?? cyan
      : violet.blended(withFraction: (t - 0.5) * 2, of: cyan) ?? violet
    let a0 = start + t * 2 * .pi
    let a1 = start + CGFloat(index + 1) / CGFloat(steps) * 2 * .pi
    let r = artworkSize * 0.75
    context.setFillColor(color.cgColor)
    context.move(to: center)
    context.addLine(to: CGPoint(x: center.x + cos(a0) * r, y: center.y + sin(a0) * r))
    context.addLine(to: CGPoint(x: center.x + cos(a1) * r, y: center.y + sin(a1) * r))
    context.closePath()
    context.fillPath()
  }
  context.restoreGState()

  let inner = NSRect(
    x: outer.minX + ringInset,
    y: outer.minY + ringInset,
    width: artworkSize - ringInset * 2,
    height: artworkSize - ringInset * 2
  )
  let innerPath = NSBezierPath(roundedRect: inner, xRadius: innerRadius, yRadius: innerRadius)
  tile.setFill()
  innerPath.fill()

  let svg = """
  <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80" width="\(inner.width)" height="\(inner.height)">
    <g fill="none" stroke-linejoin="round" stroke-linecap="round">
      <g transform="translate(22 8) scale(1.5)">
        <path d="M12 2L4 7v10l8 5 8-5V7l-8-5z" stroke="#\(cyan.hexRGB)" stroke-width="2.2"/>
        <path d="M12 7v10M8 9.5v5M16 9.5v5" stroke="#\(violet.hexRGB)" stroke-width="1.7"/>
      </g>
      <g transform="translate(8 33) scale(1.5)">
        <path d="M12 2L4 7v10l8 5 8-5V7l-8-5z" stroke="#\(cyan.hexRGB)" stroke-width="2.2"/>
        <path d="M12 7v10M8 9.5v5M16 9.5v5" stroke="#\(violet.hexRGB)" stroke-width="1.7"/>
      </g>
      <g transform="translate(36 33) scale(1.5)">
        <path d="M12 2L4 7v10l8 5 8-5V7l-8-5z" stroke="#\(cyan.hexRGB)" stroke-width="2.2"/>
        <path d="M12 7v10M8 9.5v5M16 9.5v5" stroke="#\(violet.hexRGB)" stroke-width="1.7"/>
      </g>
    </g>
  </svg>
  """
  NSImage(data: svg.data(using: .utf8)!)!.draw(in: inner)
  return image
}

func writePNG(_ image: NSImage, size: Int, opaque: Bool = false, to url: URL) throws {
  guard let rep = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size,
    bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
    colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
  ) else {
    throw NSError(domain: "generate-mobile-icons", code: 1)
  }
  guard let context = NSGraphicsContext(bitmapImageRep: rep) else {
    throw NSError(domain: "generate-mobile-icons", code: 2)
  }
  NSGraphicsContext.saveGraphicsState()
  NSGraphicsContext.current = context
  image.draw(in: NSRect(x: 0, y: 0, width: size, height: size))
  NSGraphicsContext.restoreGraphicsState()
  if opaque {
    guard let source = rep.cgImage,
      let provider = source.dataProvider,
      let rgbImage = CGImage(
        width: source.width,
        height: source.height,
        bitsPerComponent: source.bitsPerComponent,
        bitsPerPixel: source.bitsPerPixel,
        bytesPerRow: source.bytesPerRow,
        space: source.colorSpace ?? CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
        provider: provider,
        decode: nil,
        shouldInterpolate: true,
        intent: .defaultIntent
      ), let destination = CGImageDestinationCreateWithURL(url as CFURL, "public.png" as CFString, 1, nil) else {
      throw NSError(domain: "generate-mobile-icons", code: 3)
    }
    CGImageDestinationAddImage(destination, rgbImage, nil)
    guard CGImageDestinationFinalize(destination) else {
      throw NSError(domain: "generate-mobile-icons", code: 4)
    }
    return
  }
  let data = rep.representation(using: .png, properties: [:])!
  try data.write(to: url)
}

let root = URL(fileURLWithPath: CommandLine.arguments[0])
  .deletingLastPathComponent().deletingLastPathComponent()
let android = root.appendingPathComponent("android/app/src/main/res")
for (density, pixels, adaptivePixels) in [
  ("mdpi", 48, 108), ("hdpi", 72, 162), ("xhdpi", 96, 216),
  ("xxhdpi", 144, 324), ("xxxhdpi", 192, 432),
] {
  let dir = android.appendingPathComponent("mipmap-\(density)")
  try writePNG(icon(size: pixels), size: pixels, to: dir.appendingPathComponent("ic_launcher.png"))
  try writePNG(icon(size: pixels), size: pixels, to: dir.appendingPathComponent("ic_launcher_round.png"))
  // Adaptive icon foreground occupies the center safe zone so circular and squircle masks
  // cannot clip the ring or any of the three marks.
  let foreground = icon(size: adaptivePixels, insetFraction: 0.18)
  try writePNG(foreground, size: adaptivePixels, to: dir.appendingPathComponent("ic_launcher_foreground.png"))
}

let iosDir = root.appendingPathComponent("ios/App/App/Assets.xcassets/AppIcon.appiconset")
try writePNG(icon(size: 1024, opaque: true), size: 1024, opaque: true, to: iosDir.appendingPathComponent("AppIcon-512@2x.png"))
let devIcon = root.appendingPathComponent("resources/icon.png")
try writePNG(icon(size: 1024, opaque: true), size: 1024, opaque: true, to: devIcon)
fputs("Generated Android launcher densities, iOS AppIcon, and mobile dev icon.\n", stderr)
