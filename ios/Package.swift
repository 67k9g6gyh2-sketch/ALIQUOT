// swift-tools-version:5.9
// The pure calculation / protocol core, testable with `swift test` on any Mac (or a GitHub macOS runner).
// The iPhone app target (ALIQUOT.xcodeproj) compiles the same AliquotCore/ sources directly.
import PackageDescription

let package = Package(
    name: "AliquotCore",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "AliquotCore", targets: ["AliquotCore"])],
    targets: [
        .target(name: "AliquotCore", path: "AliquotCore"),
        .testTarget(name: "AliquotCoreTests", dependencies: ["AliquotCore"], path: "AliquotCoreTests")
    ]
)
