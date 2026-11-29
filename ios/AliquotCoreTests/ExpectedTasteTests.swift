import XCTest
@testable import AliquotCore

/// Parity with core.js expectedTaste / compareWithPrevious / compareTasting (fixtures/model.json → expectedTaste).
final class ExpectedTasteTests: XCTestCase {
    func result(_ s: Session) throws -> ExpectedTaste.Result {
        let inp = cupInput(from: s, cupId: s.cups[0].id)!
        return try XCTUnwrap(ExpectedTaste.forEstimate(ExtractionModel.estimate(session: s, cupInput: inp), cupInput: inp))
    }
    func strings(_ v: JSONValue?) -> [String] { v?.arrayValue?.map { $0.stringValue! } ?? [] }
    func tasting(_ v: JSONValue) -> Tasting {
        var m: [String: Double] = [:]
        if case .object(let o) = v["intensity"]! { for (k, x) in o { m[k] = x.doubleValue! } }
        return Tasting(id: "t", at: 0, intensity: m, descriptors: [])
    }

    func testParityWithJS() throws {
        let fx = try fixture("model.json")
        let e = fx["expectedTaste"]!
        let ex = try result(try fx["session"]!.decode(Session.self))
        XCTAssertEqual(ex.items.map { $0.word }, strings(e["words"]))
        for (i, v) in e["indices"]!.arrayValue!.enumerated() { near(ex.items[i].index, v.doubleValue!, 1e-12) }
        XCTAssertEqual(ex.items.map { Double($0.agree ?? -1) }, e["agree"]!.arrayValue!.map { $0.doubleValue! })
        XCTAssertEqual(ex.items.map { $0.confidence }, strings(e["confidence"]))
        XCTAssertEqual(ex.headline, e["headline"]!.stringValue!)
        XCTAssertEqual(ex.agreement, e["agreement"]!.stringValue)
        XCTAssertEqual(ex.flags, strings(e["flags"]))
        XCTAssertEqual(ex.design, e["design"]!.stringValue)

        let web = try fixture("web-export-sample.json")["payload"]!["sessions"]!.arrayValue![0].decode(Session.self)
        let vs = ExpectedTaste.compare(ex, previous: try result(web))
        XCTAssertEqual(vs.sentence, e["versusWebSample"]!["sentence"]!.stringValue!)
        XCTAssertEqual(vs.items.map { $0.word }, strings(e["versusWebSample"]!["words"]))
        let classic = ExpectedTaste.compare(ex, previous: ExpectedTaste.evaluate(tds: 1.25, pe: 20)!)
        XCTAssertEqual(classic.sentence, e["versusClassic"]!["sentence"]!.stringValue!)
        XCTAssertEqual(classic.items.map { $0.word }, strings(e["versusClassic"]!["words"]))

        let checks = ExpectedTaste.compare(ex, tasting: tasting(e["tasting"]!), history: e["history"]!.arrayValue!.map(tasting))
        let want = e["tastingChecks"]!.arrayValue!
        XCTAssertEqual(checks.map { $0.id }, want.map { $0["id"]!.stringValue! })
        for (c, w) in zip(checks, want) {
            near(c.baseline, w["baseline"]!.doubleValue!, 1e-15)
            XCTAssertEqual(c.baselineKind, w["baselineKind"]!.stringValue!)
            XCTAssertEqual(Double(c.tasted), w["tasted"]!.doubleValue!)
            XCTAssertEqual(Double(c.expected), w["expected"]!.doubleValue!)
            XCTAssertEqual(c.verdict, w["verdict"]!.stringValue!)
        }

        for p in e["points"]!.arrayValue! {
            let r = try XCTUnwrap(ExpectedTaste.evaluate(tds: p["tds"]!.doubleValue!, pe: p["pe"]!.doubleValue!))
            XCTAssertEqual(r.items.map { $0.word }, strings(p["words"]))
            for (i, v) in p["indices"]!.arrayValue!.enumerated() { near(r.items[i].index, v.doubleValue!, 1e-12) }
            XCTAssertEqual(r.headline, p["headline"]!.stringValue!)
            XCTAssertEqual(r.flags, strings(p["flags"]))
            XCTAssertNil(r.agreement)
        }
    }

    func testDirectionsFollowPublishedMaps() {
        // Stronger at the same extraction: more sour, bitter, body; less sweet (Batali 2020; Frost 2020).
        let lo = ExpectedTaste.evaluate(tds: 1.1, pe: 20)!, hi = ExpectedTaste.evaluate(tds: 1.4, pe: 20)!
        func idx(_ r: ExpectedTaste.Result, _ id: String) -> Double { r.items.first { $0.id == id }!.index }
        for id in ["sour", "bitter", "body", "astringent"] { XCTAssertGreaterThan(idx(hi, id), idx(lo, id), id) }
        XCTAssertLessThan(idx(hi, "sweet"), idx(lo, "sweet"))
        // Higher extraction at the same strength: less sour, more tea-like / bitter.
        let a = ExpectedTaste.evaluate(tds: 1.25, pe: 18)!, b = ExpectedTaste.evaluate(tds: 1.25, pe: 22)!
        XCTAssertLessThan(idx(b, "sour"), idx(a, "sour"))
        XCTAssertGreaterThan(idx(b, "teaFloral"), idx(a, "teaFloral"))
        XCTAssertGreaterThan(idx(b, "bitter"), idx(a, "bitter"))
        XCTAssertNil(ExpectedTaste.evaluate(tds: .nan, pe: 20))
    }
}
