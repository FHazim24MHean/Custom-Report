export function planHistoricalDataExport(deviceIds, descriptionsByDevice) {
  const requests = [];
  const unavailableDeviceIds = [];
  const uniqueIds = Array.from(new Set(
    (Array.isArray(deviceIds) ? deviceIds : [])
      .map((id) => String(id || "").trim())
      .filter(Boolean)
  ));

  uniqueIds.forEach((deviceId) => {
    const descriptions = descriptionsByDevice?.get(deviceId) || [];
    const specs = buildHistoricalDataExportRequestSpecs(descriptions);
    if (!specs.length) unavailableDeviceIds.push(deviceId);
    specs.forEach((requestSpec) => requests.push({ deviceId, requestSpec }));
  });

  return { requests, unavailableDeviceIds };
}

export function buildHistoricalDataExportRequestSpecs(valueDescriptions) {
  const seen = new Set();
  return (Array.isArray(valueDescriptions) ? valueDescriptions : []).flatMap((description) => {
    const queryValue = String(description?.value || "").trim();
    const phase = String(description?.type || "").trim() || null;
    if (!queryValue) return [];
    const key = `${queryValue.toUpperCase()}|${String(phase || "").toUpperCase()}`;
    if (seen.has(key)) return [];
    seen.add(key);
    return [{
      queryValue,
      phase,
      value: queryValue,
      type: String(description?.type || "").trim(),
      typeName: String(description?.typeName || "").trim(),
      valueName: String(description?.valueName || "").trim(),
      unit: String(description?.unit || "").trim(),
    }];
  });
}
