# Parcel tracker

Parcel tracker follows a parcel from the depot to the door and tells the customer where it is.
`AGENTS.md` is a symlink to this README, so agents that read `AGENTS.md` load all of it.

## What it does

The tracker receives scan events from the depots and the delivery vans. Each event names a
parcel, a place and a time. From the events it works out the state of the parcel, the next stop,
and an estimate of when the parcel arrives. The customer sees that on the tracking page and gets
a mail when the state changes.

## Running it

- Install: `npm ci`
- Build: `npm run build`
- Test: `npm test`
- Always run `npm test` before you open a pull request.

## How a parcel moves

The Aarhus depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Bergen depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Cork depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Dresden depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Eindhoven depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Faro depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Gdansk depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Hull depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Innsbruck depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Jena depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Kassel depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Lyon depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Malmo depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Nantes depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Oulu depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

The Porto depot scans a parcel when it arrives, when it is sorted onto a van, and when the van
leaves. A parcel that is not scanned onto a van by the evening is listed for the morning shift,
and the customer is told that it will arrive one day later than the first estimate said.

## Contributing

Pull requests are welcome. Never commit a file under `dist/`.
