#!/usr/bin/env swift
import CryptoKit
import Foundation

// Verify the exact generated enclosure against the public key embedded in the
// app. A typo or mismatched CI secret must not publish an unusable update.
final class Enclosures: NSObject, XMLParserDelegate {
  var values: [[String: String]] = []
  func parser(_ parser: XMLParser, didStartElement elementName: String,
              namespaceURI: String?, qualifiedName qName: String?,
              attributes: [String: String]) {
    if elementName == "enclosure" { values.append(attributes) }
  }
}

guard CommandLine.arguments.count == 5 else {
  fatalError("usage: verify-sparkle-appcast <appcast> <dmg> <public-key> <expected-url>")
}
let args = CommandLine.arguments
let parser = XMLParser(contentsOf: URL(fileURLWithPath: args[1]))!
parser.shouldResolveExternalEntities = false
let delegate = Enclosures()
parser.delegate = delegate
guard parser.parse(), delegate.values.count == 1,
      let enclosure = delegate.values.first,
      enclosure["url"] == args[4],
      let encodedSignature = enclosure["sparkle:edSignature"],
      let signature = Data(base64Encoded: encodedSignature),
      let publicKey = Data(base64Encoded: args[3]),
      let key = try? Curve25519.Signing.PublicKey(rawRepresentation: publicKey),
      let archive = try? Data(contentsOf: URL(fileURLWithPath: args[2])),
      enclosure["length"] == String(archive.count),
      key.isValidSignature(signature, for: archive)
else {
  fputs("Sparkle appcast enclosure, URL, length, or signature verification failed\n", stderr)
  exit(1)
}
print("Sparkle appcast enclosure verified")
