import XCTest
@testable import AliquotCore

/// Parity with core.js pourAnalysis / pourVsPulses / pourByStage and the percolation model fed by a scale trace
/// (fixtures/pour.json, generated from tools/pour-sim.js).
final class PourTests: XCTestCase {
    func trace(_ v: JSONValue) -> ScaleTrace {
        ScaleTrace(startedAt: v["startedAt"]!.doubleValue!, source: v["source"]?.stringValue, device: v["device"]?.stringValue,
                   divisor: v["divisor"]?.doubleValue, verified: nil,
                   samples: v["samples"]!.arrayValue!.map { $0.arrayValue!.map { $0.doubleValue! } })
    }
    func opt(_ v: JSONValue?) -> Double? { v?.doubleValue }

    func testHyTracTraceParityWithJS() throws {
        let fx = try fixture("pour.json")["hytrac"]!
        let an = PourAnalysis.analyze(trace(fx["trace"]!))
        XCTAssertTrue(an.ok)
        let e = fx["analysis"]!
        let pours = e["pours"]!.arrayValue!
        XCTAssertEqual(an.pours.count, pours.count)
        for (p, q) in zip(an.pours, pours) {
            XCTAssertEqual(p.startAt, q["startAt"]!.doubleValue!)
            XCTAssertEqual(p.endAt, q["endAt"]!.doubleValue!)
            near(p.grams, q["grams"]!.doubleValue!, 1e-9)
            near(p.meanRate, q["meanRate"]!.doubleValue!, 1e-9)
            near(p.peakRate, q["peakRate"]!.doubleValue!, 1e-9)
            if let st = opt(q["steadinessPercent"]) { near(p.steadinessPercent, st, 1e-7) } else { XCTAssertNil(p.steadinessPercent) }
            XCTAssertEqual(p.ongoing, q["ongoing"]!.boolValue!)
        }
        let steps = e["steps"]!.arrayValue!
        XCTAssertEqual(an.steps.map { $0.kind }, steps.map { $0["kind"]!.stringValue! })
        for (p, q) in zip(an.steps, steps) {
            XCTAssertEqual(p.at, q["at"]!.doubleValue!); XCTAssertEqual(p.endAt, q["endAt"]!.doubleValue!)
            near(p.delta, q["delta"]!.doubleValue!, 1e-9)
        }
        let sm = e["summary"]!
        XCTAssertEqual(an.summary?.pours, Int(sm["pours"]!.doubleValue!))
        near(an.summary?.waterInGrams, sm["waterInGrams"]!.doubleValue!, 1e-9)
        near(an.summary?.pouringSec, sm["pouringSec"]!.doubleValue!, 1e-9)
        near(an.summary?.meanRate, sm["meanRate"]!.doubleValue!, 1e-9)
        XCTAssertEqual(an.summary?.samples, Int(sm["samples"]!.doubleValue!))
        let lv = e["live"]!
        near(an.live?.rate, lv["rate"]!.doubleValue!, 1e-9)
        near(an.live?.waterIn, lv["waterIn"]!.doubleValue!, 1e-9)
        XCTAssertEqual(an.series.count, Int(e["seriesLength"]!.doubleValue!))
        let head = e["seriesHead"]!.arrayValue!
        for (p, q) in zip(an.series.prefix(3), head) { XCTAssertEqual(p.at, q["at"]!.doubleValue!); near(p.rate, q["rate"]!.doubleValue!, 1e-9) }
        let tail = e["seriesTail"]!.arrayValue!
        for (p, q) in zip(an.series.suffix(2), tail) { XCTAssertEqual(p.at, q["at"]!.doubleValue!); near(p.waterIn, q["waterIn"]!.doubleValue!, 1e-9) }
        for pair in e["pouredAt"]!.arrayValue! {
            let v = pair.arrayValue!
            near(an.pouredAt(v[0].doubleValue!), v[1].doubleValue!, 1e-9)
        }
    }

    func testScheduleComparisonParity() throws {
        let fx = try fixture("pour.json")["hytrac"]!
        let an = PourAnalysis.analyze(trace(fx["trace"]!))
        let s = try fixture("percolation.json")["session"]!.decode(Session.self)
        let vs = try XCTUnwrap(PourAnalysis.vsPulses(an, startAt: s.stages[0].events.pourStartAt, pulses: s.stages[0].pulses))
        let e = fx["vsPulses"]!
        XCTAssertEqual(vs.unmatchedPours, Int(e["unmatchedPours"]!.doubleValue!))
        for (r, q) in zip(vs.rows, e["rows"]!.arrayValue!) {
            XCTAssertEqual(r.matched, q["matched"]!.boolValue!)
            near(r.lateSec, q["lateSec"]!.doubleValue!, 1e-9)
            near(r.actualToGrams, q["actualToGrams"]!.doubleValue!, 1e-9)
        }
    }

    func testStagesParity() throws {
        let fx = try fixture("pour.json")["v42"]!
        let an = PourAnalysis.analyze(trace(fx["trace"]!))
        let stages: [Stage] = fx["session"]!["stages"]!.arrayValue!.map { v in
            let ev = v["events"]!
            return Stage(id: v["id"]!.stringValue!, label: v["label"]!.stringValue!, kind: v["kind"]!.stringValue!, waterTarget: v["waterTarget"]!.doubleValue!,
                         holdSec: nil, holdUntilBrewClockSec: nil, stir: "none", water: nil,
                         events: StageEvents(pourStartAt: ev["pourStartAt"]?.doubleValue, pourEndAt: ev["pourEndAt"]?.doubleValue,
                                             valveOpenAt: ev["valveOpenAt"]?.doubleValue, flowStopAt: ev["flowStopAt"]?.doubleValue),
                         vesselSwitches: [], fractionIds: [])
        }
        let rows = PourAnalysis.byStage(an, stages: stages)
        for (r, q) in zip(rows, fx["byStage"]!.arrayValue!) {
            XCTAssertEqual(r.pours, Int(q["pours"]!.doubleValue!))
            near(r.grams, q["grams"]!.doubleValue!, 1e-9)
            near(r.meanRate, q["meanRate"]!.doubleValue!, 1e-9)
        }
    }

    func testPercolationModelUsesTheTrace() throws {
        let fx = try fixture("pour.json")["hytrac"]!
        var s = try fixture("percolation.json")["session"]!.decode(Session.self)
        s.scaleTrace = trace(fx["trace"]!)
        let est = ExtractionModel.estimate(session: s, cupInput: cupInput(from: s, cupId: s.cups[0].id)!)
        XCTAssertTrue(est.ok, est.reasons.joined(separator: "; "))
        XCTAssertEqual(est.assumptions, fx["assumptions"]!.arrayValue!.map { $0.stringValue! })
        near(est.central?.cupTdsPercent, fx["central"]!["cupTdsPercent"]!.doubleValue!, 1e-10)
    }

    func testTraceSurvivesJournalRoundTrip() throws {
        var s = try fixture("percolation.json")["session"]!.decode(Session.self)
        s.scaleTrace = trace(try fixture("pour.json")["hytrac"]!["trace"]!)
        let back = try JSONDecoder().decode(Session.self, from: try JSONEncoder().encode(s))
        XCTAssertEqual(back.scaleTrace, s.scaleTrace)
        XCTAssertEqual(back.scaleTrace?.samples.count, 1605)
    }

    func testStillScaleHasNoPour() {
        var samples: [[Double]] = []
        for k in 0...400 { samples.append([Double(k * 100), 300 + (k % 3 == 0 ? 0.1 : 0)]) }
        XCTAssertEqual(PourAnalysis.analyze(ScaleTrace(startedAt: 1e12, samples: samples)).pours.count, 0)
        XCTAssertFalse(PourAnalysis.analyze(ScaleTrace(startedAt: 1e12, samples: [[0, 1]])).ok)
    }
}
