import type pg from "pg";
import { isUniqueViolation, type PageQuery } from "../../lib/params.js";
import type { Line } from "../submissions/fields.js";
import type { MappingField } from "./mapping.js";

export interface Insurer {
  id: number;
  name: string;
  line: Line;
  mapping: MappingField[];
  createdAt: string;
}

interface Row {
  id: string;
  name: string;
  line: Line;
  mapping: MappingField[];
  created_at: Date;
}
const toInsurer = (r: Row): Insurer => ({
  id: Number(r.id),
  name: r.name,
  line: r.line,
  mapping: r.mapping,
  createdAt: r.created_at.toISOString(),
});

export class InsurerRepository {
  constructor(private readonly pool: pg.Pool) {}

  async create(owner: number, i: { name: string; line: Line; mapping: MappingField[] }): Promise<Insurer | null> {
    try {
      const { rows } = await this.pool.query<Row>(
        "INSERT INTO insurers (api_key_id, name, line, mapping) VALUES ($1, $2, $3, $4) RETURNING id, name, line, mapping, created_at",
        [owner, i.name, i.line, JSON.stringify(i.mapping)],
      );
      return toInsurer(rows[0]!);
    } catch (err) {
      if (isUniqueViolation(err)) return null;
      throw err;
    }
  }

  async get(owner: number, id: number): Promise<Insurer | undefined> {
    const { rows } = await this.pool.query<Row>(
      "SELECT id, name, line, mapping, created_at FROM insurers WHERE api_key_id = $1 AND id = $2",
      [owner, id],
    );
    return rows[0] && toInsurer(rows[0]);
  }

  async list(owner: number, line: Line | undefined, page: PageQuery): Promise<Insurer[]> {
    const { rows } = await this.pool.query<Row>(
      "SELECT id, name, line, mapping, created_at FROM insurers WHERE api_key_id = $1 AND ($2::text IS NULL OR line = $2) ORDER BY name, line LIMIT $3 OFFSET $4",
      [owner, line ?? null, page.limit, page.offset],
    );
    return rows.map(toInsurer);
  }
}
