import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const {
  OTA_PLATFORMS,
  detectAuthOrVerificationWall,
  extractOffersFromApiJson,
  extractOffersFromDomItems,
  hasLoginCookie,
} = require('../dist/ota-platforms.js');

const REQ = {
  from: 'KMG',
  to: 'BJS',
  date: '2026-12-20',
  fromName: '昆明',
  toName: '北京',
  fromAirports: ['KMG'],
  toAirports: ['PEK', 'PKX'],
};

test('builds platform search urls for custom routes including XIY override', () => {
  const ctripUrl = OTA_PLATFORMS.ctrip.buildSearchUrl({
    from: 'XIY',
    to: 'SHA',
    date: '2026-12-20',
    fromName: '西安',
    toName: '上海',
  });
  assert.ok(ctripUrl.includes('oneway-sia-sha'));
  assert.ok(ctripUrl.includes('depdate=2026-12-20'));
  assert.ok(OTA_PLATFORMS.fliggy.buildSearchUrl(REQ).includes('depCity=KMG'));
  assert.ok(OTA_PLATFORMS.ly.buildSearchUrl(REQ).includes('KMG-BJS'));
  assert.ok(OTA_PLATFORMS.qunar.buildSearchUrl(REQ).includes('fromCode=KMG'));
});

test('extracts offers from Ctrip, Fliggy, Tongcheng, and Qunar API payloads', () => {
  const ctripBody = JSON.stringify({
    data: {
      flightItineraryList: [
        {
          flightSegments: [
            {
              flightList: [
                {
                  flightNo: 'MU5701',
                  airlineName: '东方航空',
                  departureDateTime: '2026-12-20 08:15:00',
                  arrivalDateTime: '2026-12-20 11:30:00',
                  departureAirportCode: 'KMG',
                  arrivalAirportCode: 'PKX',
                },
              ],
            },
          ],
          priceList: [{ adultPrice: 520 }, { adultPrice: 490 }],
        },
      ],
    },
  });
  const ctripOffers = extractOffersFromApiJson('ctrip', 'https://flights.ctrip.com/search', ctripBody, REQ);
  assert.equal(ctripOffers.length, 1);
  assert.equal(ctripOffers[0].price, '490.00');
  assert.equal(ctripOffers[0].flight_no, 'MU5701');
  assert.equal(ctripOffers[0].to_code, 'PKX');

  const fliggyBody = JSON.stringify({
    data: {
      flight: [
        {
          flightNo: 'CA1402',
          airlineName: '中国国航',
          depTime: '10:00',
          arrTime: '13:20',
          depAirport: 'KMG',
          arrAirport: 'PEK',
          minPrice: 510,
        },
      ],
    },
  });
  const fliggyOffers = extractOffersFromApiJson('fliggy', 'https://sjipiao.fliggy.com/api', fliggyBody, REQ);
  assert.equal(fliggyOffers.length, 1);
  assert.equal(fliggyOffers[0].price, '510.00');
  assert.equal(fliggyOffers[0].channel, 'fliggy');

  const lyBody = JSON.stringify({
    body: {
      data: {
        FlightInfoSimpleList: [
          {
            flightNo: 'CZ6162',
            airCompanyName: '南方航空',
            flyOffTime: '14:10',
            arrivalTime: '17:30',
            originAirportCode: 'KMG',
            arriveAirportCode: 'PKX',
            lowestPrice: '485',
          },
        ],
      },
    },
  });
  const lyOffers = extractOffersFromApiJson('ly', 'https://www.ly.com/api', lyBody, REQ);
  assert.equal(lyOffers.length, 1);
  assert.equal(lyOffers[0].price, '485.00');
  assert.equal(lyOffers[0].channel_name, '同程旅行');

  const qunarBody = JSON.stringify({
    data: {
      flights: [
        {
          binfo: {
            airCode: 'KN5928',
            fullName: '联合航空',
            depTime: '19:40',
            arrTime: '22:55',
            depAirport: 'KMG',
            arrAirport: 'PKX',
          },
          barePrice: 430,
        },
      ],
    },
  });
  const qunarOffers = extractOffersFromApiJson('qunar', 'https://flight.qunar.com/api', qunarBody, REQ);
  assert.equal(qunarOffers.length, 1);
  assert.equal(qunarOffers[0].price, '430.00');
  assert.equal(qunarOffers[0].flight_no, 'KN5928');
});

test('extracts offers from DOM cards and detects login or verification walls', () => {
  const domOffers = extractOffersFromDomItems(
    'ctrip',
    [
      { text: '东方航空 MU5701 08:15 长水机场 - 11:30 大兴机场 经济舱 ¥460 起' },
      { text: '无关广告 ¥99' },
    ],
    REQ,
  );
  assert.equal(domOffers.length, 1);
  assert.equal(domOffers[0].price, '460.00');
  assert.equal(domOffers[0].flight_no, 'MU5701');
  assert.equal(domOffers[0].departure, '08:15');

  assert.equal(
    detectAuthOrVerificationWall('ctrip', 'https://passport.ctrip.com/user/login', '会员登录', ''),
    'needs_login',
  );
  assert.equal(
    detectAuthOrVerificationWall('fliggy', 'https://sjipiao.fliggy.com/', '安全验证', '请完成滑动验证'),
    'verification_required',
  );
  assert.equal(
    detectAuthOrVerificationWall('qunar', 'https://flight.qunar.com/site/oneway_list.htm', '昆明到北京机票', 'MU5701 ¥460'),
    null,
  );

  assert.equal(hasLoginCookie('ctrip', [{ name: 'cticket', value: 'abc', domain: '.ctrip.com' }]), true);
  assert.equal(hasLoginCookie('ctrip', [{ name: 'random', value: 'abc', domain: '.ctrip.com' }]), false);
});
