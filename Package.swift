// swift-tools-version: 6.0

import Foundation
import PackageDescription

let testFiles = try FileManager.default.contentsOfDirectory(
  atPath: "\(Context.packageDirectory)/test/swift")

let package = Package(
  name: "TreeSitterGitattributes",
  products: [
    .library(
      name: "TreeSitterGitattributes", targets: ["TreeSitterGitattributes"])
  ],
  dependencies: [
    .package(
      url: "https://github.com/tree-sitter/swift-tree-sitter", exact: "0.10.0")
  ],
  targets: [
    .target(
      name: "TreeSitterGitattributes",
      path: ".",
      sources: ["src/parser.c", "src/scanner.c"],
      resources: [.copy("queries")],
      publicHeadersPath: "bindings/swift",
      cSettings: [.headerSearchPath("src")]
    ),
    .testTarget(
      name: "TreeSitterGitattributesTests",
      dependencies: [
        "TreeSitterGitattributes",
        .product(name: "SwiftTreeSitter", package: "swift-tree-sitter"),
      ],
      path: "test/swift",
      exclude: testFiles.filter { $0.hasSuffix(".js") }
    ),
  ],
  cLanguageStandard: .c17
)
