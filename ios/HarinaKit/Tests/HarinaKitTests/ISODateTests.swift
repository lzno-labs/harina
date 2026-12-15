// SPDX-License-Identifier: MPL-2.0
import Foundation
import XCTest
@testable import HarinaKit

final class ISODateTests: XCTestCase {
    /// The hand reader agrees with ISO8601DateFormatter on the shapes harina writes.
    func testSameAsTheFormatter() throws {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let plain = ISO8601DateFormatter()
        var seed: UInt64 = 42
        func next() -> UInt64 { seed = seed &* 6364136223846793005 &+ 1442695040888963407; return seed >> 11 }
        for _ in 0..<2000 {
            // 1970 to 2100, any millisecond.
            let ms = Double(next() % 4_102_444_800_000) / 1000
            let date = Date(timeIntervalSince1970: ms)
            let text = formatter.string(from: date)
            let fast = try XCTUnwrap(ISODate.utc(text), text)
            XCTAssertEqual(fast.timeIntervalSince1970, formatter.date(from: text)!.timeIntervalSince1970, accuracy: 0.0005, text)
            let whole = plain.string(from: date)
            XCTAssertEqual(try XCTUnwrap(ISODate.utc(whole), whole).timeIntervalSince1970,
                           plain.date(from: whole)!.timeIntervalSince1970, accuracy: 0.0005, whole)
        }
    }

    func testKnownDates() {
        XCTAssertEqual(ISODate.date("1970-01-01T00:00:00Z")?.timeIntervalSince1970, 0)
        XCTAssertEqual(ISODate.date("2026-12-10T01:52:43.855Z")?.timeIntervalSince1970 ?? 0, 1_796_867_563.855, accuracy: 0.0005)
        XCTAssertEqual(ISODate.date("2024-02-29T12:00:00.000Z")?.timeIntervalSince1970, 1_709_208_000)
        XCTAssertEqual(ISODate.string(ISODate.date("2026-12-10T01:52:43.855Z")!), "2026-12-10T01:52:43.855Z")
    }

    /// Other shapes still go to the formatter; nonsense is nil.
    func testOtherShapes() {
        XCTAssertNil(ISODate.utc("2026-12-10T01:52:43+00:00"))
        XCTAssertEqual(ISODate.date("2026-12-10T01:52:43+00:00")?.timeIntervalSince1970, 1_796_867_563)
        XCTAssertNil(ISODate.date("not a date"))
        XCTAssertNil(ISODate.utc("2026-13-10T01:52:43Z"))
        XCTAssertNil(ISODate.utc("2026-12-10T01:52:43.85xZ"))
        XCTAssertNil(ISODate.utc(""))
    }
}
