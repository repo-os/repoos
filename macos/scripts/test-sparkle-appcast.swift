#!/usr/bin/env swift
import CryptoKit
import Foundation

// A fixed, public test vector; never use this key for releases.
let key = try Curve25519.Signing.PrivateKey(rawRepresentation: Data((0..<32).map { UInt8($0) }))
let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let verifier = root.appendingPathComponent("macos/scripts/verify-sparkle-appcast.swift")
let temp = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
try FileManager.default.createDirectory(at: temp, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: temp) }
let archive = temp.appendingPathComponent("archive")
let feed = temp.appendingPathComponent("appcast.xml")
let bytes = Data("fixture".utf8)
let url = "https://example.invalid/RepoOSHub.dmg"
let signature = try key.signature(for: bytes).base64EncodedString()
try bytes.write(to: archive)
try """
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><item>
<enclosure url="\(url)" length="\(bytes.count)" sparkle:edSignature="\(signature)"/>
</item></channel></rss>
""".write(to: feed, atomically: true, encoding: .utf8)

func verify(_ publicKey: String, _ expectedURL: String) throws -> Int32 {
  let process = Process()
  process.executableURL = URL(fileURLWithPath: "/usr/bin/swift")
  process.arguments = [verifier.path, feed.path, archive.path, publicKey, expectedURL]
  process.standardOutput = FileHandle.nullDevice
  process.standardError = FileHandle.nullDevice
  try process.run()
  process.waitUntilExit()
  return process.terminationStatus
}
let publicKey = key.publicKey.rawRepresentation.base64EncodedString()
guard try verify(publicKey, url) == 0,
      try verify(publicKey, "https://example.invalid/wrong") != 0,
      try verify(Data(repeating: 0, count: 32).base64EncodedString(), url) != 0
else { fatalError("Sparkle verification accepted an invalid URL or key") }
try Data("tamper!".utf8).write(to: archive)
guard try verify(publicKey, url) != 0 else { fatalError("Sparkle verification accepted modified archive") }
print("Sparkle verifier tests passed")
