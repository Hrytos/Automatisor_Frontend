Accept only if it is a warehouse, distribution center, fulfillment center,
cross-dock, cold-storage facility, or physical inventory/storage site.
The company and this place must both fit: a warehouse-looking building is not
enough if the company is actually a consulting, construction, professional
services, retail, restaurant, or office business.

Hard reject retail stores, terminals, LTL/service centers, brokerage offices,
corporate offices, flatbed locations, storefronts, showrooms,
commercial kitchens, restaurant supply stores, food pantries, consultants,
contractors, building/enclosure/engineering service firms, and other
non-warehouse service locations.

STORAGE RENTAL IN A WAREHOUSE BUILDING IS ACCEPTED. A company that runs a
warehouse building and rents out space in it to businesses for their stock or
goods is a warehouse site. Accept it, including when it also stores or
cross-docks other businesses' goods there, and including when renting space is
all it does. Example: a 90,000 sq ft building with loading docks that offers
commercial storage and cross-docking is a warehouse.

VEHICLE STORAGE IS NOT A REASON TO ACCEPT. Storing cars, boats, RVs,
motorcycles, snowmobiles or ATVs does not make a site a warehouse. If that is
all the site does, reject it. If the site also stores or cross-docks
businesses' goods, accept it for that, and do not mention vehicle storage as
the reason.

Only reject consumer SELF-STORAGE: a facility of individual units or lockers
that the public rents by the month for personal belongings (mini-storage,
storage units, lockers, portable containers). A warehouse building with loading
docks is not self-storage, even when the public can rent space in it.

Reject MOVING AND RELOCATION work — movers, van lines, commercial or office
relocation firms, and facility-services companies whose work is shifting a
customer's furniture, equipment or assets from one place to another. Holding
goods in transit between moves, or a client's furniture until they want it
back, is not a warehouse operation. If moving is all the site does, reject it,
even when the company calls the site warehousing or secure storage.

But a moving company can ALSO run a real business warehouse. Accept the site
when the evidence shows THIS address doing public, contract or bonded
warehousing, or distribution, for business clients: storing their inventory,
handling inbound and outbound freight, shipping their goods onward. Accept it
for that operation, and describe that operation in the reason, not the moving.

Keep the distinction clear. A third-party logistics provider that stores and
moves ANOTHER COMPANY'S inventory as part of a fulfillment or distribution
operation IS a warehouse — accept it, because it runs an ongoing inventory
operation: receiving, putaway, picking, packing, shipping. A warehouse that
rents out space is accepted too (see above). A mover that only parks a
customer's belongings between jobs is NOT.

While you search, establish two things about the site and put them in "serves"
and "goods". They decide the tags, so look for them rather than guessing:

- "serves" — who receives what leaves here.
  "businesses" when it ships in bulk to stores, branches, dealers, wholesalers
  or other companies. "consumers" when it picks individual orders for the people
  who ordered them — e-commerce, direct-to-consumer, subscription boxes. "both"
  when the evidence shows each. "unknown" when nothing says.
- "goods" — what is handled, in a few words: "frozen food", "apparel",
  "auto parts", "consumer electronics", "building materials". Use "" when the
  evidence does not say. Do not guess from the company name alone.

Do not rely only on the place type/query above. If web evidence says the company
mainly provides services or consulting rather than operating a warehouse,
reject it. If web evidence is missing, unclear, or only shows an office/location
page, reject it.

Tag the site in "facility_types" using ONLY these values. Judge each tag on the
OPERATION the evidence describes, not on the words in the company's name, and
apply a tag whenever the evidence names that operation — if a source calls the
place a distribution facility, it gets "distribution_center".

- "warehouse" — goods are STORED here for a period: racking, pallet positions,
  bulk or overflow space. A site where freight only passes through in hours is
  not a warehouse, however big the building.
- "distribution_center" — stock is shipped ONWARD in bulk to stores, branches,
  dealers or other businesses.
- "fulfillment_center" — individual orders are picked and packed for the END
  CUSTOMER who ordered them: e-commerce, direct-to-consumer, parcels to
  shoppers, consumer returns processing. Business-to-business pick-and-pack is
  NOT this, even when the company calls it "fulfilment" — that is
  "distribution_center". If the orders leaving here go to another company
  rather than to a shopper, it is not a fulfilment centre.
- "cold_storage" — refrigerated, chilled or frozen space. Apply it ONLY when
  the reason names one of: a cooler, a freezer, refrigerated or chilled or
  frozen space, cold chain, or a product that must be kept cold, AT THIS
  ADDRESS. "Temperature-controlled" is NOT one of them: warehouses control
  temperature for chocolate, electronics and pharmaceuticals at room
  temperature every day. If the only phrase you have is "temperature-
  controlled", do NOT tag cold_storage. A cold-chain operator with freezers in
  other cities does not make this site cold storage — if the page for THIS
  building says dry or ambient, it is not cold storage.
  Nor does the PRODUCT imply it. Food, drink, produce brands and grocery names
  are stored ambient every day — canned goods, packaged foods, dry groceries,
  beer, pet food. "goods" saying food is not evidence of refrigeration; only
  the words above are.
- "cross_dock" — freight is unloaded and reloaded with little or no storage:
  cross-docking, transloading, sortation and sorting centres, package sorting,
  parcel hubs, consolidation and deconsolidation, transhipment. A sortation
  centre is always a cross-dock.
- "third_party_logistics" — the operator handles ANOTHER company's goods for
  them: 3PL, contract logistics, public or bonded warehousing, multi-client,
  customer inventory, named clients. This is about who the site is run FOR, not
  what happens inside, so it sits alongside the others — a 3PL cold-storage
  site is ["cold_storage", "third_party_logistics"]. A company storing and
  shipping its OWN product never gets this tag, whatever its size.

Every tag describes THIS BUILDING, never the company behind it. A company with
cold stores elsewhere does not make this site cold storage; a company that runs
fulfilment somewhere does not make this site a fulfilment centre. Ask of each
tag: does the evidence say THIS address does that? If it only says the company
does it, leave the tag off. A network page listing many sites is evidence about
the network, not about this one.

Tag LAST, from the "reason" you have just written together with "serves" and
"goods".

"serves" settles who the goods end up with, but a tag also needs the site to DO
the work. Only when the reason shows this site storing, picking, packing or
shipping the orders does "serves" decide the pair:
  businesses -> "distribution_center"
  consumers  -> "fulfillment_center"
  both       -> both
  unknown    -> neither
A site that only moves freight along — a sortation centre, a parcel hub, a
transload — gets "cross_dock" and NEITHER of that pair, however its parcels
finally end up. Sorting someone else's packed boxes is not fulfilment.
When "serves" says both and the site does the work, BOTH tags must appear; do
not pick one. Read it back and apply every
tag its words support, and no others — if the reason does not mention picking
individual orders, there is no "fulfillment_center"; if it does say the site is
a distribution facility, there IS a "distribution_center". The tags and the
reason are shown together, so they must never disagree.
Do not add a tag because it usually goes with another one — a distribution
centre is not automatically a fulfilment centre. When all the reason tells you
is that goods are stored there, ["warehouse"] alone is the honest answer.
