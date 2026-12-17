"""Build data/landbldg-2025.json.gz for the land and building view.

Reads the 2025 NAL file and writes one compact, columnar record per parcel:
land share of just value, non-school assessed and taxable value, and the
existing homestead exemption. The browser does the rest (see lb-model.js).

    python build_lb.py --source '/path/to/2025-09'
    python build_lb.py --nal '/path/to/NAL_2025_26Duval_F.csv'
    python build_lb.py --source ... --cra CRA.shp --cra-name-field NAME

--cra is optional and needs pyshp, shapely and pyproj. Without it the script
uses only the Python standard library. Inputs are never modified.
"""
import argparse, collections, csv, datetime, gzip, json, pathlib, sys

YEAR = 2025
REQUIRED = ['PARCEL_ID', 'JV', 'LND_VAL', 'AV_NSD', 'TV_NSD', 'DOR_UC']
# Existing homestead exemptions that reduce non-school taxable value: code 01
# is the first $25,000 and code 02 the additional exemption ($25,722 on the
# 2025 roll). Checked against the 2025 Duval file, where the EXEMPTIONS column
# holds 'code;amount' pairs such as '01;25000;02;25722;34;5000'. Older layouts
# carry one column per code (EXMPT_01, EXMPT_02); both are supported.
HOMESTEAD_CODES = ('01', '02')
HOMESTEAD_FIELDS = ['EXMPT_01', 'EXMPT_02']
OLD_HOMESTEAD_MAX = 25000 + 25722


def num(row, key):
    text = (row.get(key) or '').strip()
    return int(float(text)) if text else 0


def homestead_from_pairs(text):
    parts = [p.strip() for p in (text or '').split(';')]
    total = 0
    for code, amount in zip(parts[0::2], parts[1::2]):
        if code in HOMESTEAD_CODES and amount:
            total += int(float(amount))
    return total


def read_nal(path):
    cols = collections.OrderedDict((k, []) for k in ['ids', 'L', 'av', 'tv', 'hx', 'u'])
    checks = collections.Counter()
    with path.open(encoding='utf-8-sig', newline='') as f:
        reader = csv.DictReader(f)
        names = reader.fieldnames or []
        paired = 'EXEMPTIONS' in names
        missing = [k for k in REQUIRED + ([] if paired else HOMESTEAD_FIELDS) if k not in names]
        if missing:
            sys.exit(f'{path.name} is missing expected columns: {missing}\n'
                     f'Columns found: {reader.fieldnames}')
        seen = set()
        for row in reader:
            checks['nal_rows'] += 1
            try:
                pid = row['PARCEL_ID'].strip()
                jv, land = num(row, 'JV'), num(row, 'LND_VAL')
                av, tv = num(row, 'AV_NSD'), num(row, 'TV_NSD')
                hx = (homestead_from_pairs(row['EXEMPTIONS']) if paired
                      else sum(num(row, k) for k in HOMESTEAD_FIELDS))
                uc = int(row['DOR_UC'])
            except (ValueError, KeyError):
                checks['invalid_value'] += 1
                continue
            if not pid or pid in seen:
                checks['blank_or_duplicate_id'] += 1
                continue
            seen.add(pid)
            if jv <= 0:
                checks['no_just_value'] += 1
                if tv <= 0:
                    continue
                share = 1.0
            elif land > jv:
                checks['land_above_just_value'] += 1
                share = 1.0
            else:
                share = max(0, land) / jv
            if land <= 0 < jv:
                checks['no_land_value'] += 1
            if tv > av:
                checks['taxable_above_assessed'] += 1
            if hx > 0:
                checks['homesteads'] += 1
                if hx > OLD_HOMESTEAD_MAX:
                    checks['homestead_exemption_above_expected_max'] += 1
                if av - tv < hx:
                    checks['homestead_exemption_exceeds_av_minus_tv'] += 1
            checks['parcels'] += 1
            checks['total_tv_nsd'] += max(0, tv)
            checks['total_tv_land'] += round(max(0, tv) * share)
            cols['ids'].append(pid); cols['L'].append(round(share * 10000))
            cols['av'].append(av); cols['tv'].append(max(0, tv))
            cols['hx'].append(hx); cols['u'].append(uc)
    return cols, checks


def tag_cras(ids, map_path, shp_path, name_field):
    """Return (names, index per parcel) using each parcel's first-ring centroid."""
    import shapefile
    from pyproj import CRS, Transformer
    from shapely.geometry import Point, shape
    from shapely.ops import transform
    from shapely.strtree import STRtree

    reader = shapefile.Reader(str(shp_path))
    fields = [f[0] for f in reader.fields[1:]]
    if name_field not in fields:
        sys.exit(f'--cra-name-field {name_field!r} not found. Fields: {fields}')
    crs = CRS.from_wkt(pathlib.Path(shp_path).with_suffix('.prj').read_text())
    to_wgs = Transformer.from_crs(crs, 4326, always_xy=True).transform
    names, geoms = [], []
    for sr in reader.iterShapeRecords():
        names.append(str(sr.record[name_field]).strip())
        geoms.append(transform(to_wgs, shape(sr.shape.__geo_interface__)))
    tree = STRtree(geoms)
    with gzip.open(map_path, 'rt', encoding='utf-8') as f:
        parcels = json.load(f)['parcels']
    where = {}
    for p in parcels:
        if p['i'] in where:
            continue
        ring = p['p'][0]
        pt = Point(sum(c[0] for c in ring) / len(ring), sum(c[1] for c in ring) / len(ring))
        hit = 0
        for j in tree.query(pt):
            if geoms[j].contains(pt):
                hit = int(j) + 1
                break
        where[p['i']] = hit
    return names, [where.get(pid, 0) for pid in ids]


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--source', type=pathlib.Path, help="folder that contains 'Data'")
    ap.add_argument('--nal', type=pathlib.Path, help='path to the 2025 NAL CSV')
    ap.add_argument('--output', type=pathlib.Path, default=pathlib.Path(__file__).parent / 'data')
    ap.add_argument('--cra', type=pathlib.Path, help='CRA boundary shapefile (optional)')
    ap.add_argument('--cra-name-field', default='NAME')
    args = ap.parse_args()
    if not (args.source or args.nal):
        ap.error('give --source or --nal')
    nal = args.nal or args.source / 'Data' / f'{YEAR}F' / f'NAL_{YEAR}_26Duval_F.csv'
    if not nal.exists():
        sys.exit(f'NAL file not found: {nal}')

    cols, checks = read_nal(nal)
    map_path = args.output / f'parcels-{YEAR}.json.gz'
    if map_path.exists():
        with gzip.open(map_path, 'rt', encoding='utf-8') as f:
            on_map = {p['i'] for p in json.load(f)['parcels']}
        ids = set(cols['ids'])
        checks['map_parcels'] = len(on_map)
        checks['joined_to_map'] = len(on_map & ids)
        checks['on_map_without_nal_row'] = len(on_map - ids)
    out = {'year': YEAR, 'source': nal.name, 'built': datetime.date.today().isoformat(),
           'scale': {'L': 10000}, 'cras': []}
    if args.cra:
        if not map_path.exists():
            sys.exit(f'--cra needs {map_path} for parcel locations')
        names, tags = tag_cras(cols['ids'], map_path, args.cra, args.cra_name_field)
        out['cras'] = names
        cols['c'] = tags
        checks['parcels_in_a_cra'] = sum(1 for t in tags if t)
    out['checks'] = dict(checks)
    out.update(cols)

    args.output.mkdir(exist_ok=True, parents=True)
    target = args.output / f'landbldg-{YEAR}.json.gz'
    with gzip.open(target, 'wt', encoding='utf-8', compresslevel=6) as f:
        json.dump(out, f, separators=(',', ':'), allow_nan=False)

    print(f'Wrote {target} ({target.stat().st_size / 1e6:.1f} MB)')
    for key in sorted(checks):
        print(f'  {key:44s}{checks[key]:>18,}')
    tv = checks['total_tv_nsd']
    if tv:
        print(f"  {'land share of taxable value (roll)':44s}{100 * checks['total_tv_land'] / tv:>17.1f}%")
    print('Review before publishing: joined_to_map should be close to map_parcels, and the\n'
          'two homestead_exemption_* counts should be small. Large counts mean the exemption\n'
          'columns do not hold what this script assumes.')


if __name__ == '__main__':
    main()
