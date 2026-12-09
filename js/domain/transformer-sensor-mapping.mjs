export function planTransformerSensorMappings(configuredMappings, selectedIds) {
  const selected = new Set((Array.isArray(selectedIds) ? selectedIds : []).map(String));
  const mappings = [];
  for (const mapping of Array.isArray(configuredMappings) ? configuredMappings : []) {
    const deviceId = String(mapping?.deviceId || "").trim();
    if (!selected.has(deviceId)) continue;
    for (const [metric, key] of [["pressure", "pressureDeviceId"], ["temperature", "temperatureDeviceId"]]) {
      const sensorId = String(mapping?.[key] || "").trim();
      if (sensorId) mappings.push({ deviceId, sensorId, metric });
    }
  }
  return { mappings, ambiguous: [] };
}

export function mergeTransformerSensorRows(deviceTables, sensorTables, mappings) {
  const targets = new Map((deviceTables || []).map((table) => [String(table.deviceId), table]));
  const sources = new Map((sensorTables || []).map((table) => [String(table.deviceId), table]));
  for (const mapping of mappings || []) {
    const target = targets.get(String(mapping.deviceId));
    const source = sources.get(String(mapping.sensorId));
    if (!target || !source) continue;
    const metric = mapping.metric === "pressure" ? "TX_PRESSURE" : "TX_TEMPERATURE";
    const unit = mapping.metric === "pressure" ? "TxPressureUnit" : "TxTemperatureUnit";
    const byDate = new Map();
    for (const row of source.rows || []) {
      const date = String(row._capturedAt || "").slice(0, 10);
      if (date && row[metric] !== "" && row[metric] != null) byDate.set(date, row);
    }
    for (const row of target.rows || []) {
      const sensor = byDate.get(String(row._capturedAt || "").slice(0, 10));
      if (!sensor) continue;
      for (const key of [metric, `${metric}_Min`, `${metric}_Max`, unit]) {
        if (sensor[key] !== "" && sensor[key] != null) row[key] = sensor[key];
      }
    }
  }
  return deviceTables;
}
