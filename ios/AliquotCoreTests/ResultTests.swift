import XCTest
@testable import AliquotCore

/// Parity with core.js brewResult (fixtures/result.json): where the cup sits, its zones, mass line, levers and history.
final class ResultTests: XCTestCase {
    func check(_ name: String, history: [String] = []) throws {
        let fx = try fixture("result.json")
        let sessions = fx["sessions"]!
        let s = try sessions[name]!.decode(Session.self)
        let hist = try history.map { try sessions[$0]!.decode(Session.self) }
        let r = BrewResult.evaluate(s, cupId: s.cups[0].id, history: hist)
        let e = fx["results"]![name]!
        XCTAssertTrue(r.ok, name)
        let p = try XCTUnwrap(r.point), ep = e["point"]!
        XCTAssertEqual(p.source, ep["source"]!.stringValue!)
        near(p.tds, ep["tds"]!.doubleValue!, 1e-10, "\(name) tds")
        near(p.ey, ep["ey"]!.doubleValue!, 1e-10, "\(name) ey")
        if let u = ep["uTds"]?.doubleValue { near(p.uTds, u, 1e-12); near(p.uEy, ep["uEy"]!.doubleValue!, 1e-10) } else { XCTAssertNil(p.uTds) }
        XCTAssertEqual(r.tdsZone?.where_, e["zones"]!["tds"]!["where"]!.stringValue!)
        XCTAssertEqual(r.eyZone?.where_, e["zones"]!["ey"]!["where"]!.stringValue!)
        XCTAssertEqual(r.eyZone?.nearEdge, e["zones"]!["ey"]!["nearEdge"]!.boolValue!)
        near(r.line?.slope, e["line"]!["slope"]!.doubleValue!, 1e-14)
        near(r.line?.classicGramsPerLiter, e["line"]!["classicGramsPerLiter"]!.doubleValue!, 1e-9)
        XCTAssertEqual(r.classicZone?.name, e["classicZone"]!["name"]!.stringValue!)
        XCTAssertEqual(r.line?.reachesClassicRegion, e["line"]!["reachesClassicRegion"]!.boolValue!)
        let lv = e["levers"]!.arrayValue!
        XCTAssertEqual(r.levers.map { $0.id }, lv.map { $0["id"]!.stringValue! }, name)
        XCTAssertEqual(r.levers.map { $0.label }, lv.map { $0["label"]!.stringValue! })
        XCTAssertEqual(r.levers.map { $0.basis }, lv.map { $0["basis"]!.stringValue! })
        for (a, b) in zip(r.levers, lv) { near(a.tds, b["tds"]!.doubleValue!, 1e-10, a.id); near(a.ey, b["ey"]!.doubleValue!, 1e-10, a.id) }
        if let g = e["grounds"], let gp = g["percent"]?.doubleValue { near(r.grounds?.percent, gp, 1e-9); XCTAssertEqual(r.grounds?.basis, g["basis"]!.stringValue!) }
        else { XCTAssertNil(r.grounds) }
        if let m = e["model"], let res = m["residual"]?.doubleValue { near(r.model?.residual, res, 1e-9); XCTAssertEqual(r.model?.inside, m["inside"]!.boolValue!) }
        XCTAssertEqual(r.history.count, e["history"]!.arrayValue!.count)
        if let hs = e["historySummary"], let mt = hs["meanTds"]?.doubleValue {
            near(r.historySummary?.meanTds, mt, 1e-12)
            near(r.historySummary?.vsLast?.dTds, hs["vsLast"]!["dTds"]!.doubleValue!, 1e-12)
        }
    }

    func testClassicChartGeometryMatchesThePrintedChart() {
        near(BrewResult.Classic.slope(55) * 26, 1.607, 0.01)
        near(1.6 / BrewResult.Classic.slope(70), 19.66, 0.05)
        XCTAssertEqual(BrewResult.Classic.zone(tds: 1.25, ey: 20).name, "IDEAL OPTIMUM BALANCE")
        XCTAssertEqual(BrewResult.Classic.zone(tds: 1.5, ey: 16).name, "STRONG UNDER-DEVELOPED")
        XCTAssertEqual(BrewResult.Classic.zone(tds: 1.0, ey: 24).name, "WEAK BITTER")
    }

    func testCupReadWithHistory() throws { try check("cupRead", history: ["earlier", "cupRead"]) }
    func testFractionsOnly() throws { try check("fractionsOnly") }
    func testModelOnly() throws { try check("modelOnly") }
    func testCupOnlyScalesTheModelForE() throws { try check("cupOnly") }
}
