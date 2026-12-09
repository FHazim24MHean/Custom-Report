import {
  buildDerivedNominalMetrics,
  calculateAverageFromMetricKeys,
  calculatePercentUnbalanceFromMetricKeys,
  deriveRatioMetric,
  evaluateVoltageChannelsAgainstAverage,
  evaluateVoltageAgainstTolerance,
  getLineVoltageDisplayValue,
  pressureToMillibar,
  formatVoltageBreachValues,
  normalizeMetricKey,
  parseNumericValue,
} from "/js/domain/report-math.mjs";
import { fetchWithRetry, runTaskPool } from "/js/api/request-pool.mjs";
import { calculateTransformerRatio, evaluateMetricValues, evaluateTransformerSensor, getTransformerSensorDisplayValue, buildTransformerLoadReadings } from "/js/domain/report-calculations.mjs";
import { batchPowerFactorDays, choosePowerFactorReadings, fetchPowerFactorBatch, fetchPowerFactorByPriority, planPowerFactorSources, withPowerFactorNativeFallback } from "/js/domain/power-factor-source.mjs";
import { getAnalyticsThresholds } from "/js/domain/analytics-thresholds.mjs";
import {
  buildAnalyticsSummary,
  buildComplianceHeatmap,
  buildDeviceRankings,
  buildHourlyLoadProfile,
  buildParameterTrend,
  buildRangedParameterTrend,
  buildPeriodComparison,
  buildPowerQualityTimeline,
  buildScopeKey,
  getAnalyticsScopeOptions,
  getComparisonPeriodBounds,
  getDefaultComparisonPeriods,
  getParameterTrendRangeBounds,
} from "/js/domain/report-analytics.mjs";
import { buildBillingAnalytics, selectBillingTimebase } from "/js/domain/billing-analytics.mjs";
import { planHistoricalDataExport } from "/js/domain/historical-data-export.mjs";
import { filterColumnGroups, getColumnsWithData } from "/js/domain/table-columns.mjs";
import { buildUserDefinedReportRequestSpecs } from "/js/domain/value-description-aliases.mjs";
import { planTransformerSensorMappings, mergeTransformerSensorRows } from "/js/domain/transformer-sensor-mapping.mjs";
import {
  groupDeviceTablesByDate,
  filterReportDevicesBySide,
  getReportDeviceNameType,
  filterReportDevicesByGroupType,
  getReportDeviceGroupType,
  normalizeReportDeviceGroupFilter,
} from "/js/domain/report-device-filter.mjs";
import { appendGridVisEventTypes } from "/js/domain/gridvis-event-types.mjs";
import {
  collectFailedEventDevices,
  isPowerQualityEvent,
  normalizeGridVisEvents,
} from "/js/domain/gridvis-pq-events.mjs";
import { buildCalendarTimeWindowQuery } from "/js/domain/report-time-ranges.mjs";
import {
  MALAYSIA_TIME_ZONE,
  aggregateMalaysiaHourlyReadings,
  isMalaysiaMidnight,
  malaysiaDailyWindow,
} from "/js/domain/malaysia-daily-report.mjs";

import {
  API_CONFIG,
  CAPABILITY_TYPE_PREFERENCES,
  CONFIG_STORAGE_KEY,
  DEFAULT_VOLTAGE_CLASS,
  ELECTRICAL_SIDES,
  EXTRA_NOMINAL_METRIC_DEFINITIONS,
  HIDDEN_NOMINAL_METRIC_KEYS,
  LEGEND_GAP_ROWS,
  MAIN_INTAKE_REPORT_COLUMNS,
  MAIN_INTAKE_VOLTAGE_CONTEXT,
  METRIC_TOLERANCES,
  NOMINAL_EXTRA_SUFFIXES,
  NOMINAL_METRIC_DEFINITIONS,
  NOMINAL_STATUS_COLUMNS,
  NON_POWER_DATA_PLACEHOLDER,
  POWER_QUALITY_REPORT_BASE_COLUMNS,
  REPORT_METRIC_COLUMNS,
  SUBSTATION_VOLTAGE_CONTEXT,
  TRANSFORMER_MAPPING_STORAGE_KEY,
  VOLTAGE_CLASS_TOLERANCES,
  VOLTAGE_CLASS_NOMINALS,
  VOLTAGE_CLASS_VALUES,
} from "/js/config/report-config.mjs";

let REPORT_LINK_REQUEST = parseReportLinkRequest(window.location.search);
let REPORT_LINK_LOAD_ERROR = "";

const ANALYTICS_TREND_METRICS = [
  { key: "V_AVG", label: "Voltage Average (L-L)", unit: "V", decimals: 2 },
  { key: "A_AVG", label: "Current Average", unit: "A", decimals: 2 },
  { key: "LOAD_PERCENT", label: "Load", unit: "%", decimals: 2 },
  { key: "POWER_FACTOR", label: "Power Factor", unit: "", decimals: 3 },
  { key: "V_UNBALANCE", label: "Voltage Unbalance", unit: "%", decimals: 2 },
  { key: "A_UNBALANCE", label: "Current Unbalance", unit: "%", decimals: 2 },
  { key: "POWER_ACTIVE_SUM", label: "Active Power", unit: "kW", decimals: 2, scale: 0.001 },
  { key: "TEMPERATURE_EXTERNAL", label: "External Temperature", unit: "degC", decimals: 2 },
  { key: "TOP_OIL_TEMPERATURE", label: "Top Oil Temperature", unit: "degC", decimals: 2 },
  { key: "WINDING_TEMPERATURE", label: "Winding Temperature", unit: "degC", decimals: 2 },
  {
    key: "TX_TEMPERATURE",
    label: "Transformer Temperature",
    unit: "degC",
    unitColumn: "TxTemperatureUnit",
    decimals: 2,
  },
  {
    key: "TX_PRESSURE",
    label: "Transformer Pressure",
    unit: "mbar",
    unitColumn: "TxPressureUnit",
    decimals: 3,
  },
];

const state = {
  projects: [],
  devices: [],
  configDevices: [],
  selectedDeviceIds: new Set(),
  reportGroupFilter: "all",
  reportSideFilter: "all",
  reportDeviceTypeFilter: "all",
  reportDeviceSearch: "",
  reportDeviceOptionEntries: [],
  reportDeviceMatches: [],
  reportDeviceRenderedCount: 0,
  selectedType: "histvalues",
  selectedTimeRange: "today",
  projectName: API_CONFIG.defaultProjectName,
  configProjectName: API_CONFIG.defaultProjectName,
  latestReportRows: [],
  latestReportColumns: [],
  latestMainIntakeRows: [],
  latestMainIntakeColumns: [...MAIN_INTAKE_REPORT_COLUMNS],
  latestPowerQualityRows: [],
  latestPowerQualityColumns: [],
  latestCellClasses: {},
  latestColumnGroups: [],
  latestDeviceTables: [],
  latestSupportingDeviceTables: [],
  latestDatasetColumns: [],
  latestDatasetColumnGroups: [],
  activeDeviceTab: "",
  latestApiUrls: [],
  activePage: "report",
  configurationAuthenticated: false,
  configurationAuthConfigured: false,
  configurationUsername: "",
  activeResultTab: "data",
  reportSession: null,
  analyticsScopeKey: "all",
  analyticsYearPq: null,
  analyticsDeviceId: "",
  analyticsMetricKey: "",
  analyticsTrendRange: "report",
  analyticsTrendInterval: "day",
  analyticsTrendStartDate: "",
  analyticsTrendEndDate: "",
  analyticsTrendCache: new Map(),
  analyticsTrendLoading: false,
  billingTariff: {
    currency: "MYR",
    energyRate: 0,
    useTou: false,
    touDataAvailable: false,
    peakEnergyRate: 0,
    offPeakEnergyRate: 0,
    exportRate: 0,
    demandRate: 0,
    fixedCharge: 0,
    taxPercent: 0,
    afaRate: 0,
    sourceLabel: "Temporary tariff",
  },
  latestBillingSummary: null,
  latestBillingRows: [],
  latestBillingReadings: [],
  billingDataTimebase: null,
  billingDataError: "",
  billingLoadStatus: "idle",
  billingAbortController: null,
  activeConfigModule: "devices",
  configDeviceSearch: "",
  substationDeviceSearch: "",
  mainIntakeDeviceSearch: "",
  configSelectedDeviceIds: new Set(),
  deviceValueDescriptionsByProject: {},
  thresholdOverridesByProject: {},
  legacyThresholdOverridesByDevice: loadThresholdOverrides(),
  substationMappingsByProject: loadSubstationMappings(),
  transformerMappingsByProject: {},
  transformerSensorMappingsByProject: {},
  billingConfigurationsByProject: {},
  legacyTransformerMappings: loadTransformerMappings(),
  reportLinks: [],
  editingReportLinkSlug: "",
  reportLinkSlugEdited: false,
  reportAbortController: null,
  reportProgressHideTimer: null,
  dataExportResolution: "auto",
  analyticsComparisonGranularity: "month",
  analyticsPrimaryPeriod: "",
  analyticsComparisonPeriod: "",
  analyticsComparisonCache: new Map(),
  analyticsComparisonLoading: false,
};

const projectSelect = document.getElementById("projectSelect");
const refreshProjectsButton = document.getElementById("refreshProjectsButton");
const reportGroupFilterSelect = document.getElementById("reportGroupFilterSelect");
const reportSideFilterSelect = document.getElementById("reportSideFilterSelect");
const reportDeviceTypeFilterSelect = document.getElementById("reportDeviceTypeFilterSelect");
const deviceDropdown = document.getElementById("deviceDropdown");
const deviceDropdownButton = document.getElementById("deviceDropdownButton");
const deviceDropdownMenu = document.getElementById("deviceDropdownMenu");
const deviceSearchInput = document.getElementById("deviceSearchInput");
const deviceOptions = document.getElementById("deviceOptions");
const REPORT_DEVICE_OPTION_BATCH_SIZE = 100;
const typeSelect = document.getElementById("typeSelect");
const dataExportResolutionField = document.getElementById("dataExportResolutionField");
const dataExportResolutionSelect = document.getElementById("dataExportResolutionSelect");
const timeRangeSelect = document.getElementById("timeRangeSelect");
const customDateRange = document.getElementById("customDateRange");
const customStartDate = document.getElementById("customStartDate");
const customEndDate = document.getElementById("customEndDate");
const generateReportButton = document.getElementById("generateReportButton");
const exportFormatSelect = document.getElementById("exportFormatSelect");
const exportReportButton = document.getElementById("exportReportButton");
const reportTableHead = document.querySelector("#reportTable thead");
const reportTableBody = document.querySelector("#reportTable tbody");
const mainIntakeReportSection = document.getElementById("mainIntakeReportSection");
const mainIntakeReportTableHead = document.querySelector("#mainIntakeReportTable thead");
const mainIntakeReportTableBody = document.querySelector("#mainIntakeReportTable tbody");
const powerQualityReportSection = document.getElementById("powerQualityReportSection");
const powerQualityReportTableHead = document.querySelector("#powerQualityReportTable thead");
const powerQualityReportTableBody = document.querySelector("#powerQualityReportTable tbody");
const deviceTabs = document.getElementById("deviceTabs");
const statusMessage = document.getElementById("statusMessage");
const reportProgress = document.getElementById("reportProgress");
const reportProgressLabel = document.getElementById("reportProgressLabel");
const reportProgressValue = document.getElementById("reportProgressValue");
const reportProgressBar = document.getElementById("reportProgressBar");
const reportProgressFill = document.getElementById("reportProgressFill");
const reportProgressDetail = document.getElementById("reportProgressDetail");
const showReportPageButton = document.getElementById("showReportPageButton");
const showConfigPageButton = document.getElementById("showConfigPageButton");
const configurationAuthButton = document.getElementById("configurationAuthButton");
const configurationLoginModal = document.getElementById("configurationLoginModal");
const configurationLoginForm = document.getElementById("configurationLoginForm");
const configurationUsernameInput = document.getElementById("configurationUsernameInput");
const configurationPasswordInput = document.getElementById("configurationPasswordInput");
const configurationLoginError = document.getElementById("configurationLoginError");
const submitConfigurationLoginButton = document.getElementById("submitConfigurationLoginButton");
const closeConfigurationLoginButton = document.getElementById("closeConfigurationLoginButton");
const cancelConfigurationLoginButton = document.getElementById("cancelConfigurationLoginButton");
const reportPage = document.getElementById("reportPage");
const configPage = document.getElementById("configPage");
const reportResultsEmpty = document.getElementById("reportResultsEmpty");
const reportResultsWorkspace = document.getElementById("reportResultsWorkspace");
const dataResultTab = document.getElementById("dataResultTab");
const analyticsResultTab = document.getElementById("analyticsResultTab");
const billingResultTab = document.getElementById("billingResultTab");
const dataResultPanel = document.getElementById("dataResultPanel");
const analyticsResultPanel = document.getElementById("analyticsResultPanel");
const billingResultPanel = document.getElementById("billingResultPanel");
const analyticsContext = document.getElementById("analyticsContext");
const analyticsScopeSelect = document.getElementById("analyticsScopeSelect");
const analyticsEmptyState = document.getElementById("analyticsEmptyState");
const analyticsContent = document.getElementById("analyticsContent");
const analyticsKpis = document.getElementById("analyticsKpis");
const analyticsDeviceSelect = document.getElementById("analyticsDeviceSelect");
const analyticsMetricSelect = document.getElementById("analyticsMetricSelect");
const analyticsTrendRangeSelect = document.getElementById("analyticsTrendRangeSelect");
const analyticsTrendIntervalSelect = document.getElementById("analyticsTrendIntervalSelect");
const analyticsTrendStartDate = document.getElementById("analyticsTrendStartDate");
const analyticsTrendEndDate = document.getElementById("analyticsTrendEndDate");
const loadAnalyticsTrendButton = document.getElementById("loadAnalyticsTrendButton");
const analyticsAnnualChartTitle = document.getElementById("analyticsAnnualChartTitle");
const analyticsAnnualChart = document.getElementById("analyticsAnnualChart");
const analyticsMonthlyChartTitle = document.getElementById("analyticsMonthlyChartTitle");
const analyticsMonthlyLegend = document.getElementById("analyticsMonthlyLegend");
const analyticsMonthlyChart = document.getElementById("analyticsMonthlyChart");
const analyticsTrendMessage = document.getElementById("analyticsTrendMessage");
const analyticsTrendLegend = document.getElementById("analyticsTrendLegend");
const analyticsComparisonGranularitySelect = document.getElementById("analyticsComparisonGranularitySelect");
const analyticsPrimaryPeriodInput = document.getElementById("analyticsPrimaryPeriodInput");
const analyticsComparisonPeriodInput = document.getElementById("analyticsComparisonPeriodInput");
const analyticsPrimaryPeriodLabel = document.getElementById("analyticsPrimaryPeriodLabel");
const analyticsComparisonPeriodLabel = document.getElementById("analyticsComparisonPeriodLabel");
const loadAnalyticsComparisonButton = document.getElementById("loadAnalyticsComparisonButton");
const analyticsComplianceHeatmap = document.getElementById("analyticsComplianceHeatmap");
const analyticsHeatmapMessage = document.getElementById("analyticsHeatmapMessage");
const analyticsDeviceRanking = document.getElementById("analyticsDeviceRanking");
const analyticsPqLegend = document.getElementById("analyticsPqLegend");
const analyticsPqTimeline = document.getElementById("analyticsPqTimeline");
const analyticsPqMessage = document.getElementById("analyticsPqMessage");
const analyticsPqStatus = document.getElementById("analyticsPqStatus");
const analyticsPqPanel = analyticsPqTimeline.closest(".analytics-pq-panel");
const analyticsLoadProfileTitle = document.getElementById("analyticsLoadProfileTitle");
const analyticsLoadProfileLegend = document.getElementById("analyticsLoadProfileLegend");
const analyticsLoadProfileChart = document.getElementById("analyticsLoadProfileChart");
const analyticsLoadProfileMessage = document.getElementById("analyticsLoadProfileMessage");
const analyticsGroupTableBody = document.getElementById("analyticsGroupTableBody");
const analyticsMetricTableBody = document.getElementById("analyticsMetricTableBody");
const billingContext = document.getElementById("billingContext");
const billingCurrencySelect = document.getElementById("billingCurrencySelect");
const billingRateModeSelect = document.getElementById("billingRateModeSelect");
const billingEnergyRateInput = document.getElementById("billingEnergyRateInput");
const billingPeakRateInput = document.getElementById("billingPeakRateInput");
const billingOffPeakRateInput = document.getElementById("billingOffPeakRateInput");
const billingExportRateInput = document.getElementById("billingExportRateInput");
const billingDemandRateInput = document.getElementById("billingDemandRateInput");
const billingFixedChargeInput = document.getElementById("billingFixedChargeInput");
const billingTaxInput = document.getElementById("billingTaxInput");
const billingAfaRateInput = document.getElementById("billingAfaRateInput");
const recalculateBillingButton = document.getElementById("recalculateBillingButton");
const billingKpis = document.getElementById("billingKpis");
const billingAvailabilityMessage = document.getElementById("billingAvailabilityMessage");
const retryBillingButton = document.getElementById("retryBillingButton");
const billingTableBody = document.getElementById("billingTableBody");
const configProjectSummary = document.getElementById("configProjectSummary");
const configMetricForm = document.getElementById("configMetricForm");
const configProjectSelect = document.getElementById("configProjectSelect");
const configDeviceSearch = document.getElementById("configDeviceSearch");
const selectAllFilteredConfigButton = document.getElementById("selectAllFilteredConfigButton");
const clearFilteredConfigButton = document.getElementById("clearFilteredConfigButton");
const configDeviceCount = document.getElementById("configDeviceCount");
const configDeviceList = document.getElementById("configDeviceList");
const substationNameInput = document.getElementById("substationNameInput");
const addSubstationButton = document.getElementById("addSubstationButton");
const substationAssignmentSelect = document.getElementById("substationAssignmentSelect");
const substationSideSelect = document.getElementById("substationSideSelect");
const assignSelectedSubstationButton = document.getElementById("assignSelectedSubstationButton");
const clearSelectedSubstationButton = document.getElementById("clearSelectedSubstationButton");
const substationCount = document.getElementById("substationCount");
const substationList = document.getElementById("substationList");
const mainIntakeNameInput = document.getElementById("mainIntakeNameInput");
const addMainIntakeButton = document.getElementById("addMainIntakeButton");
const mainIntakeAssignmentSelect = document.getElementById("mainIntakeAssignmentSelect");
const mainIntakeSideSelect = document.getElementById("mainIntakeSideSelect");
const assignSelectedMainIntakeButton = document.getElementById("assignSelectedMainIntakeButton");
const clearSelectedMainIntakeButton = document.getElementById("clearSelectedMainIntakeButton");
const mainIntakeCount = document.getElementById("mainIntakeCount");
const mainIntakeList = document.getElementById("mainIntakeList");
const applyConfigButton = document.getElementById("applyConfigButton");
const monthlyThresholdMonth = document.getElementById("monthlyThresholdMonth");
const monthlyThresholdHint = document.getElementById("monthlyThresholdHint");
const applyMonthlyThresholdButton = document.getElementById("applyMonthlyThresholdButton");
const resetConfigSelectionButton = document.getElementById("resetConfigSelectionButton");
const transformerHtDeviceSelect = document.getElementById("transformerHtDeviceSelect");
const transformerLvDeviceSelect = document.getElementById("transformerLvDeviceSelect");
const addTransformerMappingButton = document.getElementById("addTransformerMappingButton");
const sensorHvtSelect = document.getElementById("sensorHvtSelect");
const sensorTemperatureSelect = document.getElementById("sensorTemperatureSelect");
const sensorPressureSelect = document.getElementById("sensorPressureSelect");
const saveSensorMappingButton = document.getElementById("saveSensorMappingButton");
const sensorMappingList = document.getElementById("sensorMappingList");
const transformerMappingList = document.getElementById("transformerMappingList");
const deviceManagementTab = document.getElementById("deviceManagementTab");
const substationManagementTab = document.getElementById("substationManagementTab");
const mainIntakeManagementTab = document.getElementById("mainIntakeManagementTab");
const transformerMappingTab = document.getElementById("transformerMappingTab");
const reportLinksTab = document.getElementById("reportLinksTab");
const billingConfigurationTab = document.getElementById("billingConfigurationTab");
const scheduledReportsTab = document.getElementById("scheduledReportsTab");
const scheduledReportsPanel = document.getElementById("scheduledReportsPanel");
const deviceManagementPanel = document.getElementById("deviceManagementPanel");
const substationManagementPanel = document.getElementById("substationManagementPanel");
const mainIntakeManagementPanel = document.getElementById("mainIntakeManagementPanel");
const transformerMappingPanel = document.getElementById("transformerMappingPanel");
const reportLinksPanel = document.getElementById("reportLinksPanel");
const billingConfigurationPanel = document.getElementById("billingConfigurationPanel");
const substationDeviceSearch = document.getElementById("substationDeviceSearch");
const substationDeviceCount = document.getElementById("substationDeviceCount");
const substationDeviceList = document.getElementById("substationDeviceList");
const selectAllSubstationDevicesButton = document.getElementById("selectAllSubstationDevicesButton");
const clearSubstationDevicesButton = document.getElementById("clearSubstationDevicesButton");
const mainIntakeDeviceSearch = document.getElementById("mainIntakeDeviceSearch");
const mainIntakeDeviceCount = document.getElementById("mainIntakeDeviceCount");
const mainIntakeDeviceList = document.getElementById("mainIntakeDeviceList");
const selectAllMainIntakeDevicesButton = document.getElementById("selectAllMainIntakeDevicesButton");
const clearMainIntakeDevicesButton = document.getElementById("clearMainIntakeDevicesButton");
const reportLinkCount = document.getElementById("reportLinkCount");
const reportLinkSlugInput = document.getElementById("reportLinkSlugInput");
const reportLinkGroupTypeSelect = document.getElementById("reportLinkGroupTypeSelect");
const reportLinkGroupSelect = document.getElementById("reportLinkGroupSelect");
const reportLinkSideSelect = document.getElementById("reportLinkSideSelect");
const reportLinkRangeSelect = document.getElementById("reportLinkRangeSelect");
const reportLinkTypeSelect = document.getElementById("reportLinkTypeSelect");
const reportLinkCustomDates = document.getElementById("reportLinkCustomDates");
const reportLinkStartDate = document.getElementById("reportLinkStartDate");
const reportLinkEndDate = document.getElementById("reportLinkEndDate");
const reportLinkAutorunCheckbox = document.getElementById("reportLinkAutorunCheckbox");
const reportLinkEnabledCheckbox = document.getElementById("reportLinkEnabledCheckbox");
const saveReportLinkButton = document.getElementById("saveReportLinkButton");
const cancelReportLinkEditButton = document.getElementById("cancelReportLinkEditButton");
const reportLinkList = document.getElementById("reportLinkList");
const billingConfigTariffNameInput = document.getElementById("billingConfigTariffNameInput");
const billingConfigCurrencySelect = document.getElementById("billingConfigCurrencySelect");
const billingConfigUseTouSelect = document.getElementById("billingConfigUseTouSelect");
const billingConfigEnergyRateInput = document.getElementById("billingConfigEnergyRateInput");
const billingConfigPeakRateInput = document.getElementById("billingConfigPeakRateInput");
const billingConfigOffPeakRateInput = document.getElementById("billingConfigOffPeakRateInput");
const billingConfigExportRateInput = document.getElementById("billingConfigExportRateInput");
const billingConfigDemandRateInput = document.getElementById("billingConfigDemandRateInput");
const billingConfigFixedChargeInput = document.getElementById("billingConfigFixedChargeInput");
const billingConfigMinimumChargeInput = document.getElementById("billingConfigMinimumChargeInput");
const billingConfigTaxInput = document.getElementById("billingConfigTaxInput");
const billingConfigAfaRateInput = document.getElementById("billingConfigAfaRateInput");
const billingConfigPeakStartInput = document.getElementById("billingConfigPeakStartInput");
const billingConfigPeakEndInput = document.getElementById("billingConfigPeakEndInput");
const billingConfigPeakDays = document.getElementById("billingConfigPeakDays");
const billingConfigHint = document.getElementById("billingConfigHint");
const saveBillingConfigurationButton = document.getElementById("saveBillingConfigurationButton");
const customReportGroupsByProject = {};
let editingCustomReportGroupId = "";
const customReportGroupSelection = new Set();

document.addEventListener("DOMContentLoaded", async () => {
  bindEvents();
  toggleCustomDateRange(false);
  updateReportModeControls();
  renderConfigMetricForm();
  initializeMonthlyThresholdMonth();
  renderActivePage();
  renderDeviceTables([]);
  renderMainIntakeReportTable();
  await refreshConfigurationAuthStatus();
  try {
    const shortLinkRequest = await resolveShortReportLinkRequest(window.location.pathname);
    if (shortLinkRequest) {
      REPORT_LINK_REQUEST = shortLinkRequest;
    }
  } catch (error) {
    REPORT_LINK_LOAD_ERROR = error.message;
  }
  await loadProjects();
  if (REPORT_LINK_LOAD_ERROR) {
    setStatus(REPORT_LINK_LOAD_ERROR, true);
  } else {
    await applyReportLinkRequest(REPORT_LINK_REQUEST);
  }
});

function bindEvents() {
  document.addEventListener("click", (event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !["date", "month"].includes(input.type)) return;
    if (input.disabled || input.readOnly || typeof input.showPicker !== "function") return;
    try {
      input.showPicker();
    } catch (_error) {
      // Native date fields remain editable when the picker cannot be opened programmatically.
    }
  });
  showReportPageButton.addEventListener("click", () => {
    state.activePage = "report";
    renderActivePage();
  });

  showConfigPageButton.addEventListener("click", () => {
    if (state.configurationAuthenticated) {
      state.activePage = "config";
      renderActivePage();
      return;
    }
    openConfigurationLogin();
  });

  configurationAuthButton.addEventListener("click", async () => {
    if (state.configurationAuthenticated) {
      await logoutConfiguration();
      return;
    }
    openConfigurationLogin();
  });
  configurationLoginForm.addEventListener("submit", handleConfigurationLogin);
  closeConfigurationLoginButton.addEventListener("click", closeConfigurationLogin);
  cancelConfigurationLoginButton.addEventListener("click", closeConfigurationLogin);
  configurationLoginModal.addEventListener("click", (event) => {
    if (event.target === configurationLoginModal) closeConfigurationLogin();
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !configurationLoginModal.classList.contains("hidden")) {
      closeConfigurationLogin();
    }
  });

  analyticsScopeSelect.addEventListener("change", () => {
    state.analyticsScopeKey = analyticsScopeSelect.value || "all";
    renderAnalyticsPage();
    void loadSelectedAnalyticsComparison();
  });
  analyticsDeviceSelect.addEventListener("change", () => {
    state.analyticsDeviceId = analyticsDeviceSelect.value || "";
    state.analyticsMetricKey = "";
    resetAnalyticsComparisonPeriods();
    renderAnalyticsPage();
    void loadSelectedAnalyticsComparison();
  });
  analyticsMetricSelect.addEventListener("change", () => {
    state.analyticsMetricKey = analyticsMetricSelect.value || "";
    resetAnalyticsComparisonPeriods();
    renderAnalyticsPage();
    void loadSelectedAnalyticsComparison();
  });
  analyticsTrendRangeSelect.addEventListener("change", () => {
    state.analyticsTrendRange = analyticsTrendRangeSelect.value;
    renderAnalyticsPage();
  });
  analyticsTrendIntervalSelect.addEventListener("change", () => {
    state.analyticsTrendInterval = analyticsTrendIntervalSelect.value;
    renderAnalyticsPage();
  });
  analyticsTrendStartDate.addEventListener("change", () => {
    state.analyticsTrendStartDate = analyticsTrendStartDate.value;
    renderAnalyticsPage();
  });
  analyticsTrendEndDate.addEventListener("change", () => {
    state.analyticsTrendEndDate = analyticsTrendEndDate.value;
    renderAnalyticsPage();
  });
  loadAnalyticsTrendButton.addEventListener("click", loadSelectedAnalyticsTrend);
  analyticsComparisonGranularitySelect.addEventListener("change", () => {
    state.analyticsComparisonGranularity = analyticsComparisonGranularitySelect.value || "month";
    resetAnalyticsComparisonPeriods();
    renderAnalyticsPage();
  });
  analyticsPrimaryPeriodInput.addEventListener("change", () => {
    state.analyticsPrimaryPeriod = analyticsPrimaryPeriodInput.value;
    renderAnalyticsPage();
  });
  analyticsComparisonPeriodInput.addEventListener("change", () => {
    state.analyticsComparisonPeriod = analyticsComparisonPeriodInput.value;
    renderAnalyticsPage();
  });
  loadAnalyticsComparisonButton.addEventListener("click", loadSelectedAnalyticsComparison);

  dataResultTab.addEventListener("click", () => setActiveResultTab("data"));
  analyticsResultTab.addEventListener("click", () => setActiveResultTab("analytics"));
  billingResultTab.addEventListener("click", () => setActiveResultTab("billing"));
  recalculateBillingButton.addEventListener("click", () => {
    readBillingTariffInputs();
    renderBillingAnalytics();
  });
  retryBillingButton.addEventListener("click", () => { void loadBillingForReport(true); });

  deviceManagementTab.addEventListener("click", () => setActiveConfigModule("devices"));
  substationManagementTab.addEventListener("click", () => setActiveConfigModule("substations"));
  mainIntakeManagementTab.addEventListener("click", () => setActiveConfigModule("main-intakes"));
  transformerMappingTab.addEventListener("click", () => setActiveConfigModule("transformers"));
  document.querySelectorAll(".mapping-device-search").forEach((input) => {
    input.addEventListener("input", () => filterMappingDeviceOptions(input));
  });
  reportLinksTab.addEventListener("click", () => setActiveConfigModule("report-links"));
  billingConfigurationTab.addEventListener("click", () => setActiveConfigModule("billing"));
  scheduledReportsTab.addEventListener("click", () => { setActiveConfigModule("schedules"); void loadScheduleDrafts(); });
  document.getElementById("scheduleScopeType").addEventListener("change", () => { scheduleSelectedScope.clear(); document.getElementById("scheduleScopePreview").textContent = ""; renderScheduleScopeOptions(); });
  document.getElementById("scheduleScopeSearch").addEventListener("input", renderScheduleScopeOptions);
  document.getElementById("scheduleRecipientSearch").addEventListener("input", renderScheduleRecipientOptions);
  document.getElementById("newScheduleDraft").addEventListener("click", resetScheduleEditor);
  document.getElementById("previewScheduleScope").addEventListener("click", previewScheduleScope);
  document.getElementById("previewScheduleTime").addEventListener("click", previewScheduleTime);
  document.getElementById("testScheduleCollection").addEventListener("click", testScheduleCollection);
  ["scheduleFrequency", "scheduleTime", "scheduleDay"].forEach((id) => document.getElementById(id).addEventListener("change", () => { document.getElementById("scheduleTimePreview").textContent = ""; }));
  document.getElementById("saveRecipientAddressBook").addEventListener("click", saveRecipientAddressBook);
  document.getElementById("scheduleDraftForm").addEventListener("submit", saveScheduleDraft);
  document.getElementById("scheduleDraftList").addEventListener("click", handleScheduleLibraryClick);
  saveBillingConfigurationButton.addEventListener("click", saveBillingConfiguration);

  deviceDropdownButton.addEventListener("click", () => {
    const isHidden = deviceDropdownMenu.classList.contains("hidden");
    deviceDropdownMenu.classList.toggle("hidden", !isHidden);
    deviceDropdownButton.setAttribute("aria-expanded", String(isHidden));
    if (isHidden) deviceSearchInput.focus();
  });

  deviceSearchInput.addEventListener("input", (event) => {
    state.reportDeviceSearch = event.target.value;
    renderDeviceOptions({ reuseIndex: true });
  });

  deviceOptions.addEventListener("scroll", () => {
    if (deviceOptions.scrollTop + deviceOptions.clientHeight >= deviceOptions.scrollHeight - 80) {
      appendNextReportDeviceOptions();
    }
  });

  deviceDropdown.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      deviceDropdownMenu.classList.add("hidden");
      deviceDropdownButton.setAttribute("aria-expanded", "false");
      deviceDropdownButton.focus();
    }
  });

  document.addEventListener("click", (event) => {
    if (!deviceDropdown.contains(event.target)) {
      deviceDropdownMenu.classList.add("hidden");
      deviceDropdownButton.setAttribute("aria-expanded", "false");
    }
  });

  refreshProjectsButton.addEventListener("click", loadProjects);

  projectSelect.addEventListener("change", async (event) => {
    state.projectName = event.target.value;
    await loadDevices();
  });

  reportGroupFilterSelect.addEventListener("change", (event) => {
    state.reportGroupFilter = normalizeReportDeviceGroupFilter(event.target.value);
    state.reportDeviceSearch = "";
    deviceSearchInput.value = "";
    pruneSelectedReportDevicesToFilter();
    renderDeviceOptions();
  });

  reportSideFilterSelect.addEventListener("change", (event) => {
    state.reportSideFilter = event.target.value;
    state.reportDeviceSearch = "";
    deviceSearchInput.value = "";
    pruneSelectedReportDevicesToFilter();
    renderDeviceOptions();
  });

  reportDeviceTypeFilterSelect.addEventListener("change", (event) => {
    state.reportDeviceTypeFilter = event.target.value;
    state.reportDeviceSearch = "";
    deviceSearchInput.value = "";
    pruneSelectedReportDevicesToFilter();
    renderDeviceOptions();
  });

  configProjectSelect.addEventListener("change", async (event) => {
    state.configProjectName = String(event.target.value || "");
    resetCustomReportGroup();
    state.substationDeviceSearch = "";
    state.mainIntakeDeviceSearch = "";
    substationDeviceSearch.value = "";
    mainIntakeDeviceSearch.value = "";
    resetReportLinkForm();
    await loadConfigDevices();
    if (state.activeConfigModule === "schedules") void loadScheduleDrafts();
  });

  typeSelect.addEventListener("change", (event) => {
    state.selectedType = event.target.value;
    updateReportModeControls();
  });

  dataExportResolutionSelect.addEventListener("change", (event) => {
    state.dataExportResolution = String(event.target.value || "auto");
  });

  timeRangeSelect.addEventListener("change", (event) => {
    state.selectedTimeRange = event.target.value;
    toggleCustomDateRange(state.selectedTimeRange === "custom");
  });

  configDeviceSearch.addEventListener("input", (event) => {
    state.configDeviceSearch = String(event.target.value || "");
    renderConfigFilteredControls();
  });

  substationDeviceSearch.addEventListener("input", (event) => {
    state.substationDeviceSearch = String(event.target.value || "");
    renderCompactMappingDeviceList("substation");
  });

  mainIntakeDeviceSearch.addEventListener("input", (event) => {
    state.mainIntakeDeviceSearch = String(event.target.value || "");
    renderCompactMappingDeviceList("main-intake");
  });

  if (monthlyThresholdMonth) {
    monthlyThresholdMonth.addEventListener("change", updateMonthlyThresholdHint);
  }

  selectAllFilteredConfigButton.addEventListener("click", () => {
    getFilteredConfigDevices().forEach((device) => {
      state.configSelectedDeviceIds.add(device.devid);
    });
    renderConfigDeviceSelectionViews();
    updateConfigMetricCurrentThresholds();
  });

  clearFilteredConfigButton.addEventListener("click", () => {
    getFilteredConfigDevices().forEach((device) => {
      state.configSelectedDeviceIds.delete(device.devid);
    });
    renderConfigDeviceSelectionViews();
    updateConfigMetricCurrentThresholds();
  });

  selectAllSubstationDevicesButton.addEventListener("click", () => {
    setCompactFilteredDeviceSelection("substation", true);
  });
  clearSubstationDevicesButton.addEventListener("click", () => {
    setCompactFilteredDeviceSelection("substation", false);
  });
  selectAllMainIntakeDevicesButton.addEventListener("click", () => {
    setCompactFilteredDeviceSelection("main-intake", true);
  });
  clearMainIntakeDevicesButton.addEventListener("click", () => {
    setCompactFilteredDeviceSelection("main-intake", false);
  });

  addSubstationButton.addEventListener("click", addSubstationForConfigProject);
  assignSelectedSubstationButton.addEventListener("click", assignSelectedDevicesToSubstation);
  clearSelectedSubstationButton.addEventListener("click", clearSelectedDeviceSubstations);
  if (addMainIntakeButton) {
    addMainIntakeButton.addEventListener("click", addMainIntakeForConfigProject);
  }
  if (assignSelectedMainIntakeButton) {
    assignSelectedMainIntakeButton.addEventListener("click", assignSelectedDevicesToMainIntake);
  }
  if (clearSelectedMainIntakeButton) {
    clearSelectedMainIntakeButton.addEventListener("click", clearSelectedDeviceMainIntakes);
  }

  if (applyConfigButton) {
    applyConfigButton.addEventListener("click", applyThresholdConfigToSelectedDevices);
  }
  if (applyMonthlyThresholdButton) {
    applyMonthlyThresholdButton.addEventListener("click", applyMonthlyThresholdsToSelectedDevices);
  }
  if (resetConfigSelectionButton) {
    resetConfigSelectionButton.addEventListener("click", clearThresholdConfigForSelectedDevices);
  }
  addTransformerMappingButton.addEventListener("click", saveTransformerMapping);
  saveSensorMappingButton.addEventListener("click", saveSensorMapping);
  sensorHvtSelect.addEventListener("change", () => {
    const mappings = state.transformerSensorMappingsByProject[state.configProjectName] || [];
    const mapping = mappings.find((item) => String(item.deviceId) === sensorHvtSelect.value);
    sensorTemperatureSelect.value = mapping?.temperatureDeviceId || "";
    sensorPressureSelect.value = mapping?.pressureDeviceId || "";
  });
  reportLinkSlugInput.addEventListener("input", () => {
    state.reportLinkSlugEdited = true;
  });
  reportLinkSlugInput.addEventListener("blur", () => {
    reportLinkSlugInput.value = slugifyReportLinkPart(reportLinkSlugInput.value);
  });
  reportLinkGroupTypeSelect.addEventListener("change", () => {
    renderReportLinkGroupOptions("");
    updateReportLinkSideControl();
    suggestReportLinkSlug();
  });
  document.getElementById("customReportGroupSearch").addEventListener("input", renderCustomReportGroupDevices);
  document.getElementById("customReportGroupSelectAll").addEventListener("click", () => {
    document.querySelectorAll("#customReportGroupDevices input[type=checkbox]").forEach((input) => customReportGroupSelection.add(input.value));
    renderCustomReportGroupDevices();
  });
  document.getElementById("customReportGroupClear").addEventListener("click", () => { customReportGroupSelection.clear(); renderCustomReportGroupDevices(); });
  document.getElementById("customReportGroupCancel").addEventListener("click", resetCustomReportGroup);
  document.getElementById("customReportGroupSave").addEventListener("click", saveCustomReportGroup);
  reportLinkGroupSelect.addEventListener("change", suggestReportLinkSlug);
  reportLinkSideSelect.addEventListener("change", suggestReportLinkSlug);
  reportLinkRangeSelect.addEventListener("change", renderReportLinkCustomDates);
  saveReportLinkButton.addEventListener("click", saveReportLink);
  cancelReportLinkEditButton.addEventListener("click", resetReportLinkForm);

  generateReportButton.addEventListener("click", onGenerateReport);
  exportReportButton.addEventListener("click", onExportReport);
}

function loadThresholdOverrides() {
  try {
    const stored = window.localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!stored) {
      return {};
    }
    const parsed = JSON.parse(stored);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch (_error) {
    return {};
  }
}

function getProjectThresholdOverrides(projectName = state.projectName) {
  const safeProjectName = String(projectName || "");
  if (!state.thresholdOverridesByProject[safeProjectName]) {
    state.thresholdOverridesByProject[safeProjectName] = {};
  }
  return state.thresholdOverridesByProject[safeProjectName];
}

async function migrateLegacyBrowserConfiguration(projectName, devices) {
  const safeProjectName = String(projectName || "").trim();
  if (!safeProjectName) return;

  const deviceIds = new Set(
    (Array.isArray(devices) ? devices : [])
      .map((device) => String(device?.devid || "").trim())
      .filter(Boolean)
  );
  const serverThresholds = getProjectThresholdOverrides(safeProjectName);
  const legacyThresholds = state.legacyThresholdOverridesByDevice || {};
  let thresholdsChanged = false;
  if (!Object.keys(serverThresholds).length) {
    Object.entries(legacyThresholds).forEach(([deviceId, thresholds]) => {
      if (deviceIds.has(String(deviceId))) {
        serverThresholds[String(deviceId)] = thresholds;
        thresholdsChanged = true;
      }
    });
  }

  const legacyMappings = (Array.isArray(state.legacyTransformerMappings)
    ? state.legacyTransformerMappings
    : []).filter((mapping) => String(mapping?.projectName || "") === safeProjectName);
  const mappingsChanged =
    !getProjectTransformerMappings(safeProjectName).length && legacyMappings.length > 0;
  if (mappingsChanged) {
    state.transformerMappingsByProject[safeProjectName] = legacyMappings;
  }

  if (thresholdsChanged) {
    await requestJson(buildAppApiPath("projects", safeProjectName, "device-thresholds"), {
      method: "PUT",
      body: { thresholdsByDevice: serverThresholds },
    });
  }
  if (mappingsChanged) {
    await requestJson(buildAppApiPath("projects", safeProjectName, "transformer-mappings"), {
      method: "PUT",
      body: { mappings: legacyMappings },
    });
  }
  if (!thresholdsChanged && !mappingsChanged) return;

  await fetchProjectSubstationConfig(safeProjectName, { force: true });

  deviceIds.forEach((deviceId) => delete state.legacyThresholdOverridesByDevice[deviceId]);
  state.legacyTransformerMappings = state.legacyTransformerMappings.filter(
    (mapping) => String(mapping?.projectName || "") !== safeProjectName
  );
  try {
    if (Object.keys(state.legacyThresholdOverridesByDevice).length) {
      window.localStorage.setItem(
        CONFIG_STORAGE_KEY,
        JSON.stringify(state.legacyThresholdOverridesByDevice)
      );
    } else {
      window.localStorage.removeItem(CONFIG_STORAGE_KEY);
    }
    if (state.legacyTransformerMappings.length) {
      window.localStorage.setItem(
        TRANSFORMER_MAPPING_STORAGE_KEY,
        JSON.stringify(state.legacyTransformerMappings)
      );
    } else {
      window.localStorage.removeItem(TRANSFORMER_MAPPING_STORAGE_KEY);
    }
  } catch (_error) {
    // Server persistence has already succeeded; stale browser data is harmless.
  }
}

function loadSubstationMappings() {
  return {};
}

function loadTransformerMappings() {
  try {
    const stored = window.localStorage.getItem(TRANSFORMER_MAPPING_STORAGE_KEY);
    if (!stored) {
      return [];
    }
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter(Boolean) : [];
  } catch (_error) {
    return [];
  }
}

async function saveThresholdOverrides(projectName = state.configProjectName) {
  const safeProjectName = String(projectName || "").trim();
  if (!safeProjectName) {
    throw new Error("Select a project before saving thresholds.");
  }
  const payload = await requestJson(
    buildAppApiPath("projects", safeProjectName, "device-thresholds"),
    {
      method: "PUT",
      body: {
        thresholdsByDevice: getProjectThresholdOverrides(safeProjectName),
      },
    }
  );
  applyProjectConfigurationPayload(safeProjectName, payload);
}

async function saveTransformerMappings(projectName = state.configProjectName) {
  const safeProjectName = String(projectName || "").trim();
  if (!safeProjectName) {
    throw new Error("Select a project before saving transformer mappings.");
  }
  const payload = await requestJson(
    buildAppApiPath("projects", safeProjectName, "transformer-mappings"),
    {
      method: "PUT",
      body: {
        mappings: getProjectTransformerMappings(safeProjectName),
      },
    }
  );
  applyProjectConfigurationPayload(safeProjectName, payload);
}

function getConfigMetricDefinitions() {
  return EXTRA_NOMINAL_METRIC_DEFINITIONS.filter((definition) =>
    NOMINAL_STATUS_COLUMNS.includes(definition.column)
  );
}

function getMonthlyThresholdMetricDefinitions() {
  return getConfigMetricDefinitions().filter((definition) =>
    definition?.key &&
    definition.key !== "TRANSFORMATION_RATIO" &&
    String(definition?.queryValue || "").trim()
  );
}

function initializeMonthlyThresholdMonth() {
  if (monthlyThresholdMonth && !monthlyThresholdMonth.value) {
    monthlyThresholdMonth.value = getPreviousMonthInputValue();
  }
  updateMonthlyThresholdHint();
}

function getPreviousMonthInputValue() {
  const now = new Date();
  now.setDate(1);
  now.setMonth(now.getMonth() - 1);
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
}

function getMonthRangeFromInput(monthValue) {
  const match = String(monthValue || "").trim().match(/^(\d{4})-(\d{2})$/);
  if (!match) {
    return null;
  }

  const year = Number.parseInt(match[1], 10);
  const monthIndex = Number.parseInt(match[2], 10) - 1;
  if (!Number.isFinite(year) || !Number.isFinite(monthIndex) || monthIndex < 0 || monthIndex > 11) {
    return null;
  }

  const start = new Date(Date.UTC(year, monthIndex, 1));
  const end = new Date(Date.UTC(year, monthIndex + 1, 0));
  return {
    monthValue: `${match[1]}-${match[2]}`,
    startDate: `${match[1]}-${match[2]}-01`,
    endDate: `${end.getUTCFullYear()}-${String(end.getUTCMonth() + 1).padStart(2, "0")}-${String(
      end.getUTCDate()
    ).padStart(2, "0")}`,
    label: start.toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
      timeZone: "UTC",
    }),
  };
}

function updateMonthlyThresholdHint() {
  if (!monthlyThresholdHint) {
    return;
  }
  const range = getMonthRangeFromInput(monthlyThresholdMonth?.value);
  const monthLabel = range?.label || "the selected month";
  monthlyThresholdHint.textContent =
    `For the selected devices, use ${monthLabel}'s daily aggregates to set ` +
    "min = average Min and max = average Max. The month's average Avg is stored as reference metadata. " +
    "Transformation Ratio is left unchanged.";
}

function getConfigMetricInputId(metricKey, bound) {
  return `config-${String(metricKey || "").toLowerCase()}-${String(bound || "").toLowerCase()}`;
}

function getConfigMetricCurrentThresholdId(metricKey) {
  return `config-${String(metricKey || "").toLowerCase()}-current-threshold`;
}

function renderConfigMetricForm() {
  if (!configMetricForm) {
    return;
  }
  configMetricForm.innerHTML = "";
  getConfigMetricDefinitions().forEach((definition) => {
    const wrapper = document.createElement("section");
    wrapper.className = "config-metric-card";

    const title = document.createElement("h4");
    title.className = "config-metric-title";
    title.textContent = definition.column;

    const currentThreshold = document.createElement("p");
    currentThreshold.id = getConfigMetricCurrentThresholdId(definition.key);
    currentThreshold.className = "config-metric-current";

    const grid = document.createElement("div");
    grid.className = "config-metric-grid";

    ["min", "max"].forEach((bound) => {
      const field = document.createElement("label");
      field.className = "field-group";
      field.htmlFor = getConfigMetricInputId(definition.key, bound);

      const label = document.createElement("span");
      label.className = "field-label";
      label.textContent = `${bound === "min" ? "Minimum" : "Maximum"}${definition.unitValue ? ` (${definition.unitValue})` : ""}`;

      const input = document.createElement("input");
      input.id = getConfigMetricInputId(definition.key, bound);
      input.className = "input-control";
      input.type = "number";
      input.step = "any";
      input.value = String(METRIC_TOLERANCES?.[definition.key]?.[bound] ?? "");

      field.appendChild(label);
      field.appendChild(input);
      grid.appendChild(field);
    });

    wrapper.appendChild(title);
    wrapper.appendChild(currentThreshold);
    wrapper.appendChild(grid);
    configMetricForm.appendChild(wrapper);
  });
  updateConfigMetricCurrentThresholds();
}

function updateConfigMetricCurrentThresholds() {
  getConfigMetricDefinitions().forEach((definition) => {
    const summaryNode = document.getElementById(getConfigMetricCurrentThresholdId(definition.key));
    if (!summaryNode) {
      return;
    }
    summaryNode.textContent = buildConfigMetricCurrentThresholdText(definition.key);
  });
}

function buildConfigMetricCurrentThresholdText(metricKey) {
  const normalizedMetricKey = normalizeMetricKey(metricKey);
  const unit = getToleranceUnitByMetricKey(normalizedMetricKey);
  const selectedDeviceIds = [...state.configSelectedDeviceIds].filter(Boolean);

  if (!selectedDeviceIds.length) {
    const tolerance = getMetricTolerance(normalizedMetricKey);
    return `Current: ${formatConfigThresholdRange(tolerance, unit)} (default)`;
  }

  const toleranceRanges = [];
  const monthlySources = new Set();
  let customCount = 0;

  selectedDeviceIds.forEach((deviceId) => {
    const tolerance = getMetricTolerance(normalizedMetricKey, {
      deviceId,
      projectName: state.configProjectName,
    });
    if (Number.isFinite(tolerance?.min) && Number.isFinite(tolerance?.max)) {
      toleranceRanges.push(formatConfigThresholdRange(tolerance, unit));
    }

    const override = getProjectThresholdOverrides(state.configProjectName)?.[String(deviceId || "")]?.[normalizedMetricKey];
    if (Number.isFinite(override?.min) && Number.isFinite(override?.max)) {
      customCount += 1;
      if (String(override?.sourceLabel || "").trim()) {
        monthlySources.add(String(override.sourceLabel).trim());
      }
    }
  });

  if (!toleranceRanges.length) {
    return "Current: -";
  }

  const uniqueRanges = Array.from(new Set(toleranceRanges));
  if (uniqueRanges.length > 1) {
    return `Current: Mixed across ${selectedDeviceIds.length} selected device(s)`;
  }

  const suffix =
    customCount === 0
      ? "default"
      : customCount === selectedDeviceIds.length
        ? "custom"
        : `${customCount}/${selectedDeviceIds.length} custom`;
  const sourceText =
    monthlySources.size === 1 && customCount === selectedDeviceIds.length
      ? ` | source ${Array.from(monthlySources)[0]}`
      : "";
  return `Current: ${uniqueRanges[0]} (${suffix})${sourceText}`;
}

function formatConfigThresholdRange(tolerance, unit = "") {
  if (!Number.isFinite(tolerance?.min) || !Number.isFinite(tolerance?.max)) {
    return "-";
  }
  return `${formatToleranceValue(tolerance.min, unit)} to ${formatToleranceValue(tolerance.max, unit)}`;
}

function renderActivePage() {
  const showingConfig = state.activePage === "config" && state.configurationAuthenticated;
  if (state.activePage === "config" && !showingConfig) {
    state.activePage = "report";
  }
  reportPage.classList.toggle("hidden", showingConfig);
  configPage.classList.toggle("hidden", !showingConfig);
  showReportPageButton.classList.toggle("active", !showingConfig);
  showConfigPageButton.classList.toggle("active", showingConfig);
  if (showingConfig) {
    renderConfigPage();
  } else {
    renderResultWorkspace();
  }
}

async function refreshConfigurationAuthStatus() {
  try {
    const response = await fetch("/auth/status", {
      headers: { Accept: "application/json" },
      credentials: "same-origin",
    });
    if (!response.ok) throw new Error(`Status ${response.status}`);
    const result = await response.json();
    state.configurationAuthConfigured = Boolean(result.configured);
    state.configurationAuthenticated = Boolean(result.authenticated);
    state.configurationUsername = String(result.username || "");
  } catch (_error) {
    state.configurationAuthConfigured = false;
    state.configurationAuthenticated = false;
    state.configurationUsername = "";
  }
  updateConfigurationAuthUi();
  if (!state.configurationAuthenticated && state.activePage === "config") {
    state.activePage = "report";
    renderActivePage();
  }
}

function updateConfigurationAuthUi() {
  configurationAuthButton.textContent = state.configurationAuthenticated
    ? `Sign out (${state.configurationUsername || "configuration"})`
    : "Configuration Login";
  configurationAuthButton.classList.toggle("authenticated", state.configurationAuthenticated);
}

function openConfigurationLogin(message = "") {
  configurationLoginError.textContent = message || (
    state.configurationAuthConfigured
      ? ""
      : "Configuration credentials are not configured on this server."
  );
  configurationPasswordInput.value = "";
  configurationLoginModal.classList.remove("hidden");
  document.body.classList.add("modal-open");
  window.setTimeout(() => configurationUsernameInput.focus(), 0);
}

function closeConfigurationLogin() {
  configurationLoginModal.classList.add("hidden");
  document.body.classList.remove("modal-open");
  configurationLoginError.textContent = "";
  configurationPasswordInput.value = "";
}

async function handleConfigurationLogin(event) {
  event.preventDefault();
  configurationLoginError.textContent = "";
  submitConfigurationLoginButton.disabled = true;
  try {
    const response = await fetch("/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        username: configurationUsernameInput.value,
        password: configurationPasswordInput.value,
      }),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `Login failed (${response.status}).`);
    state.configurationAuthConfigured = true;
    state.configurationAuthenticated = true;
    state.configurationUsername = String(result.username || configurationUsernameInput.value || "");
    updateConfigurationAuthUi();
    closeConfigurationLogin();
    state.activePage = "config";
    renderActivePage();
  } catch (error) {
    configurationLoginError.textContent = error.message;
    configurationPasswordInput.value = "";
    configurationPasswordInput.focus();
  } finally {
    submitConfigurationLoginButton.disabled = false;
  }
}

async function logoutConfiguration() {
  try {
    await fetch("/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    });
  } finally {
    state.configurationAuthenticated = false;
    state.configurationUsername = "";
    state.activePage = "report";
    updateConfigurationAuthUi();
    renderActivePage();
  }
}

function setActiveResultTab(tabId) {
  const safeTabId = ["data", "analytics", "billing"].includes(tabId) ? tabId : "data";
  if (!state.reportSession) return;
  if (state.reportSession.reportType === "hist-events" && safeTabId !== "data") return;
  state.activeResultTab = safeTabId;
  renderResultWorkspace();
  if (safeTabId === "analytics") void loadSelectedAnalyticsComparison();
  if (safeTabId === "billing") void loadBillingForReport();
}

function renderResultWorkspace() {
  const hasSession = Boolean(state.reportSession);
  reportResultsEmpty.classList.toggle("hidden", hasSession);
  reportResultsWorkspace.classList.toggle("hidden", !hasSession);
  if (!hasSession) return;

  const supportsDerivedViews = state.reportSession.reportType === "histvalues";
  analyticsResultTab.disabled = !supportsDerivedViews;
  billingResultTab.disabled = !supportsDerivedViews;
  if (!supportsDerivedViews && state.activeResultTab !== "data") state.activeResultTab = "data";

  const entries = [
    { id: "data", tab: dataResultTab, panel: dataResultPanel },
    { id: "analytics", tab: analyticsResultTab, panel: analyticsResultPanel },
    { id: "billing", tab: billingResultTab, panel: billingResultPanel },
  ];
  entries.forEach((entry) => {
    const active = entry.id === state.activeResultTab;
    entry.tab.classList.toggle("active", active);
    entry.tab.setAttribute("aria-selected", active ? "true" : "false");
    entry.panel.classList.toggle("hidden", !active);
  });

  if (state.activeResultTab === "analytics") {
    renderAnalyticsPage();
    if (!state.analyticsYearPq) void loadAnalyticsYearPowerQuality();
  }
  if (state.activeResultTab === "billing") {
    if (state.billingLoadStatus === "ready" || state.billingLoadStatus === "error") renderBillingAnalytics();
    else renderBillingLoadingState();
  }
}

function renderBillingLoadingState() {
  billingContext.textContent = "Loading billing intervals for the generated report...";
  billingAvailabilityMessage.textContent = "Loading billing data from GridVis...";
  billingAvailabilityMessage.classList.remove("warning");
  retryBillingButton.classList.add("hidden");
  recalculateBillingButton.disabled = true;
  document.getElementById("billingKpis").replaceChildren();
  document.getElementById("billingTableBody").replaceChildren();
}

async function loadBillingForReport(force = false) {
  const session = state.reportSession;
  if (!session || session.reportType !== "histvalues" || state.billingLoadStatus === "loading" || (!force && state.billingLoadStatus !== "idle")) return;
  state.billingAbortController?.abort();
  const controller = new AbortController();
  state.billingAbortController = controller;
  state.billingLoadStatus = "loading";
  state.latestBillingSummary = null;
  state.latestBillingRows = [];
  if (state.activeResultTab === "billing") renderBillingLoadingState();
  try {
    const result = await fetchBillingIntervalReadings(session.projectName, session.deviceIds, { type: "histvalues", range: session.range, startDate: session.startDate, endDate: session.endDate, malaysiaDaily: true, windowOverride: session.billingWindow, signal: controller.signal }, { timebase: session.billingTimebase });
    if (state.reportSession !== session || controller.signal.aborted) return;
    state.latestBillingReadings = result.readings;
    state.billingDataTimebase = result.timebase;
    state.billingTariff.touDataAvailable = Number(result.timebase) > 0 && Number(result.timebase) <= 900;
    state.billingDataError = result.warning;
    state.billingLoadStatus = "ready";
  } catch (error) {
    if (state.reportSession !== session || controller.signal.aborted) return;
    state.latestBillingReadings = [];
    state.billingDataTimebase = null;
    state.billingTariff.touDataAvailable = false;
    state.billingDataError = error.message;
    state.billingLoadStatus = "error";
    console.warn("Billing interval fetch failed; using report aggregates:", error);
  } finally {
    if (state.billingAbortController === controller) state.billingAbortController = null;
    if (state.reportSession === session && !controller.signal.aborted) {
      recalculateBillingButton.disabled = false;
      if (state.activeResultTab === "billing") renderBillingAnalytics();
    }
  }
}

function renderAnalyticsPage() {
  const records = getLatestAnalyticsRecords();
  const events = getLatestAnalyticsEvents();
  renderAnalyticsScopeOptions(records);

  const hasRecords = records.length > 0;
  analyticsEmptyState.classList.toggle("hidden", hasRecords);
  analyticsContent.classList.toggle("hidden", !hasRecords);
  analyticsContext.textContent = hasRecords
    ? `${state.reportSession?.projectLabel || getProjectDisplayName(state.projectName)} | ${state.reportSession?.rangeLabel || getSelectedRangeLabel()} | Generated report data`
    : "Generate a historical values report to calculate analytics.";
  if (!hasRecords) return;

  const summary = buildAnalyticsSummary(records, events, {
    scopeKey: state.analyticsScopeKey,
  });
  renderAnalyticsKpis(summary);
  renderAnalyticsTrends();
  renderAnalyticsOperationalViews(records, events);
  renderAnalyticsGroupTable(summary.groups);
  renderAnalyticsMetricTable(summary.metrics);
}

function renderAnalyticsScopeOptions(records) {
  const options = getAnalyticsScopeOptions(records);
  const validKeys = new Set(["all", ...options.map((option) => option.key)]);
  if (!validKeys.has(state.analyticsScopeKey)) state.analyticsScopeKey = "all";

  analyticsScopeSelect.innerHTML = '<option value="all">All report groups</option>';
  options.forEach((option) => {
    const element = document.createElement("option");
    element.value = option.key;
    element.textContent = option.label;
    analyticsScopeSelect.appendChild(element);
  });
  analyticsScopeSelect.value = state.analyticsScopeKey;
}

function renderAnalyticsKpis(summary) {
  const compliantTotal = summary.compliantCount + summary.warningCount;
  const cards = [
    {
      label: "Devices",
      value: summary.deviceCount,
      note: `${summary.recordCount} reading row(s)`,
    },
    {
      label: "Compliance",
      value: formatAnalyticsRate(summary.complianceRate),
      note: `${compliantTotal} compliant row(s)`,
      className: "accent",
    },
    {
      label: "Warnings",
      value: summary.warningCount,
      note: "Within limits, near threshold",
    },
    {
      label: "Failed",
      value: summary.failedCount,
      note: `${summary.unavailableCount} row(s) without evaluable data`,
      className: summary.failedCount ? "alert" : "",
    },
    {
      label: "PQ Events",
      value: summary.eventCount,
      note: "Events in the generated range",
    },
  ];

  analyticsKpis.innerHTML = "";
  cards.forEach((card) => {
    const element = document.createElement("article");
    element.className = `analytics-kpi ${card.className || ""}`.trim();
    element.innerHTML = `
      <span class="analytics-kpi-label">${escapeHtml(card.label)}</span>
      <strong class="analytics-kpi-value">${escapeHtml(String(card.value))}</strong>
      <span class="analytics-kpi-note">${escapeHtml(card.note)}</span>
    `;
    analyticsKpis.appendChild(element);
  });
}

function renderAnalyticsGroupTable(groups) {
  analyticsGroupTableBody.innerHTML = "";
  if (!groups.length) {
    analyticsGroupTableBody.innerHTML = '<tr class="empty-row"><td colspan="9">No group data in this scope.</td></tr>';
    return;
  }
  groups.forEach((group) => {
    const row = document.createElement("tr");
    appendAnalyticsCell(row, formatAnalyticsGroupType(group.groupType));
    appendAnalyticsCell(row, group.groupName);
    appendAnalyticsCell(row, group.deviceCount);
    appendAnalyticsCell(row, group.recordCount);
    appendAnalyticsCell(row, group.compliantCount, "analytics-count-pass");
    appendAnalyticsCell(row, group.warningCount, "analytics-count-warning");
    appendAnalyticsCell(row, group.failedCount, "analytics-count-fail");
    appendAnalyticsRateCell(row, group.complianceRate);
    appendAnalyticsCell(row, group.eventCount);
    analyticsGroupTableBody.appendChild(row);
  });
}

function renderAnalyticsMetricTable(metrics) {
  analyticsMetricTableBody.innerHTML = "";
  if (!metrics.length) {
    analyticsMetricTableBody.innerHTML = '<tr class="empty-row"><td colspan="6">No metric data in this scope.</td></tr>';
    return;
  }
  metrics.forEach((metric) => {
    const row = document.createElement("tr");
    appendAnalyticsCell(row, metric.metric);
    appendAnalyticsCell(row, metric.pass, "analytics-count-pass");
    appendAnalyticsCell(row, metric.warning, "analytics-count-warning");
    appendAnalyticsCell(row, metric.fail, "analytics-count-fail");
    appendAnalyticsCell(row, metric.unavailable);
    appendAnalyticsRateCell(row, metric.complianceRate);
    analyticsMetricTableBody.appendChild(row);
  });
}

function renderAnalyticsTrends() {
  const deviceTables = getAnalyticsTrendDeviceTables();
  const validDeviceIds = new Set(deviceTables.map((table) => String(table?.deviceId || "")));
  if (!validDeviceIds.has(state.analyticsDeviceId)) {
    state.analyticsDeviceId = String(deviceTables[0]?.deviceId || "");
  }

  analyticsDeviceSelect.innerHTML = "";
  deviceTables.forEach((deviceTable) => {
    const option = document.createElement("option");
    option.value = String(deviceTable.deviceId || "");
    option.textContent = deviceTable.label || getDeviceDisplayName(deviceTable.deviceId);
    analyticsDeviceSelect.appendChild(option);
  });
  analyticsDeviceSelect.value = state.analyticsDeviceId;

  const selectedTable = deviceTables.find(
    (table) => String(table?.deviceId || "") === state.analyticsDeviceId
  );
  const availableMetrics = ANALYTICS_TREND_METRICS
    .filter((metric) => getAnalyticsTrendSamples(selectedTable, metric).length > 0)
    .map((metric) => resolveAnalyticsTrendMetric(selectedTable, metric));
  const validMetricKeys = new Set(availableMetrics.map((metric) => metric.key));
  if (!validMetricKeys.has(state.analyticsMetricKey)) {
    state.analyticsMetricKey = availableMetrics[0]?.key || "";
  }

  analyticsMetricSelect.innerHTML = "";
  availableMetrics.forEach((metric) => {
    const option = document.createElement("option");
    option.value = metric.key;
    option.textContent = metric.unit ? `${metric.label} (${metric.unit})` : metric.label;
    analyticsMetricSelect.appendChild(option);
  });
  analyticsMetricSelect.value = state.analyticsMetricKey;
  analyticsDeviceSelect.disabled = !deviceTables.length;
  analyticsMetricSelect.disabled = !availableMetrics.length;

  const metric = availableMetrics.find((item) => item.key === state.analyticsMetricKey);
  syncAnalyticsTrendRangeControls();
  if (!selectedTable || !metric) {
    analyticsTrendLegend.innerHTML = '<span><i class="analytics-line-key annual"></i>Average and range</span>';
    analyticsAnnualChartTitle.textContent = "Monthly average";
    analyticsMonthlyChartTitle.textContent = "Choose two periods";
    analyticsMonthlyLegend.innerHTML = "";
    loadAnalyticsComparisonButton.disabled = true;
    renderAnalyticsChartEmpty(analyticsAnnualChart, "No numeric parameter history is available for this scope.");
    renderAnalyticsChartEmpty(analyticsMonthlyChart, "Select a device with historical parameter data.");
    analyticsTrendMessage.textContent = "The chart uses numeric values retained in the generated report.";
    return;
  }

  const reportSamples = getAnalyticsTrendSamples(selectedTable, metric);
  const voltageClass = metric.key === "V_AVG" ? getAnalyticsVoltageClass(selectedTable.deviceId) : "";
  const tolerance = metric.key === "V_AVG" ? VOLTAGE_CLASS_TOLERANCES[voltageClass] : getMetricTolerance(metric.key, { deviceId: selectedTable.deviceId });
  let thresholdMetric = metric;
  if (["TX_PRESSURE", "TX_TEMPERATURE"].includes(metric.key)) {
    const units = new Set((selectedTable.rows || []).filter((row) => Number.isFinite(parseNumericValue(row?.[metric.key]))).map((row) => String(row?.[metric.unitColumn] || "").trim().toLowerCase()));
    thresholdMetric = { ...metric, unit: units.size === 1 ? [...units][0] : "" };
  }
  const trendThresholds = getAnalyticsThresholds(thresholdMetric, tolerance, voltageClass);
  analyticsTrendLegend.innerHTML = '<span><i class="analytics-line-key annual"></i>Average and range</span>' + trendThresholds.map((threshold) =>
    `<span><i class="analytics-line-key threshold ${threshold.level === "warning" ? "threshold-warning" : ""}"></i>${escapeHtml(threshold.label)}: ${escapeHtml(formatCompactNumber(threshold.value, 6))}${metric.unit ? ` ${escapeHtml(metric.unit)}` : ""}</span>`
  ).join("");
  const isReportRange = state.analyticsTrendRange === "report";
  const bounds = isReportRange ? null : getParameterTrendRangeBounds(
    state.analyticsTrendRange, state.analyticsTrendStartDate, state.analyticsTrendEndDate
  );
  const interval = state.analyticsTrendRange === "custom" ? state.analyticsTrendInterval : "auto";
  const trendKey = bounds ? getAnalyticsTrendCacheKey(selectedTable.deviceId, metric.key, bounds, interval) : "";
  const trendSamples = isReportRange ? reportSamples : state.analyticsTrendCache.get(trendKey);
  const trend = isReportRange ? buildParameterTrend(reportSamples) : buildRangedParameterTrend(trendSamples || [], bounds, interval);
  const unitSuffix = metric.unit ? ` (${metric.unit})` : "";
  const trendPoints = isReportRange ? trend.annual.points : trend?.points || [];
  const trendLabel = isReportRange ? trend.annual.label || "Generated report" : bounds
    ? `${bounds.startDate} to ${bounds.endDate}` : "Choose valid dates";
  analyticsAnnualChartTitle.textContent = `${metric.label} | ${trendLabel}${unitSuffix}`;
  if (!isReportRange && (!bounds || !trend || !state.analyticsTrendCache.has(trendKey))) {
    renderAnalyticsChartEmpty(analyticsAnnualChart, bounds && !trend
      ? "Hourly charts support a maximum of 31 days."
      : bounds
      ? "Choose Load Trends to request this date range from GridVis."
      : "Select a valid start and end date.");
  } else {
    renderAnalyticsLineChart(analyticsAnnualChart, {
      ariaLabel: `${metric.label} ${isReportRange ? "monthly" : trend.granularity} statistics for ${trendLabel}`,
      xLabels: trendPoints.map((point) => point.label),
      series: [{ label: "Average", color: "#0f766e", values: trendPoints.map((point) => point.average) }],
      ranges: trendPoints.map((point) => ({ min: point.min, max: point.max })),
      thresholds: trendThresholds,
      decimals: metric.decimals,
      unit: metric.unit,
      compactDayLabels: trendPoints.length > 15,
      compactHourLabels: trendPoints.length > 15,
    });
  }

  syncAnalyticsComparisonControls(reportSamples);
  const comparisonSamples = getAnalyticsComparisonSamples(reportSamples, selectedTable.deviceId, metric.key);
  const comparison = buildPeriodComparison(comparisonSamples, {
    granularity: state.analyticsComparisonGranularity,
    primaryPeriod: state.analyticsPrimaryPeriod,
    comparisonPeriod: state.analyticsComparisonPeriod,
  });
  if (!comparison.primary || !comparison.comparison) {
    analyticsMonthlyChartTitle.textContent = "Choose two valid periods";
    analyticsMonthlyLegend.innerHTML = "";
    renderAnalyticsChartEmpty(analyticsMonthlyChart, "Select valid primary and comparison periods.");
  } else {
    const primaryValues = comparison.primary.points.map((point) => point.average);
    const comparisonValues = comparison.comparison.points.map((point) => point.average);
    const voltageClass = metric.key === "V_AVG" ? getAnalyticsVoltageClass(selectedTable.deviceId) : "";
    const voltageTolerance = voltageClass ? VOLTAGE_CLASS_TOLERANCES[voltageClass] : null;
    analyticsMonthlyChartTitle.textContent = `${comparison.primary.label} vs ${comparison.comparison.label}${unitSuffix}`;
    analyticsMonthlyLegend.innerHTML = `
      <span><i class="analytics-line-key current"></i>${escapeHtml(comparison.primary.label)}</span>
      <span><i class="analytics-line-key previous"></i>${escapeHtml(comparison.comparison.label)}</span>
      ${voltageTolerance ? `<span><i class="analytics-line-key threshold"></i>${escapeHtml(voltageClass)} limits: ${voltageTolerance.min}-${voltageTolerance.max} V</span>` : ""}
    `;
    renderAnalyticsLineChart(analyticsMonthlyChart, {
      ariaLabel: `${metric.label} comparison for ${comparison.primary.label} and ${comparison.comparison.label}`,
      xLabels: comparison.xLabels,
      series: [
        { label: comparison.primary.label, color: "#0f766e", values: primaryValues },
        { label: comparison.comparison.label, color: "#d97706", values: comparisonValues },
      ],
      thresholds: voltageTolerance ? [voltageTolerance.min, voltageTolerance.max] : [],
      decimals: metric.decimals,
      unit: metric.unit,
      compactDayLabels: state.analyticsComparisonGranularity !== "year",
    });
  }

  const periodsAvailable = trendPoints.filter((point) => point.count > 0).length;
  const messages = isReportRange
    ? [`${trend.sampleCount} reading(s) available; ${periodsAvailable} of the latest 12 months are plotted.`]
    : !bounds ? ["Select valid dates for the trend range."]
      : !trend ? ["Hourly charts support a maximum of 31 days."]
      : !state.analyticsTrendCache.has(trendKey) ? ["Choose Load Trends to request the selected range from GridVis."]
        : [`${trend.sampleCount} reading(s) available in ${periodsAvailable} ${trend.granularity} period(s).`];
  if (isReportRange && periodsAvailable < 12) messages.push("Choose a date range and Load Trends for more history.");
  if (!comparison.primary?.sampleCount || !comparison.comparison?.sampleCount) {
    messages.push("One or both selected periods are not loaded. Choose Load Comparison to request them from GridVis.");
  }
  if (metric.key === "V_AVG") {
    messages.push("Voltage is line-to-line, calculated from phase voltage when necessary. Limits require an assigned side or identifiable voltage class.");
  }
  analyticsTrendMessage.textContent = messages.join(" ");
}

function getAnalyticsTrendDeviceTables() {
  return (Array.isArray(state.latestDeviceTables) ? state.latestDeviceTables : [])
    .filter((deviceTable) => {
      if (state.analyticsScopeKey === "all") return true;
      const deviceId = String(deviceTable?.deviceId || "");
      const mainIntake = isDeviceAssignedToMainIntake(deviceId);
      const groupType = mainIntake ? "main-intake" : "substation";
      const groupName = mainIntake
        ? getProjectAssignedMainIntake(state.projectName, deviceId) || "Unassigned"
        : getProjectAssignedSubstation(state.projectName, deviceId) || "Unassigned";
      return buildScopeKey(groupType, groupName) === state.analyticsScopeKey;
    })
    .sort((left, right) => String(left?.label || "").localeCompare(String(right?.label || "")));
}

function getAnalyticsVoltageClass(deviceId) {
  const id = String(deviceId || "");
  const mainIntake = isDeviceAssignedToMainIntake(id);
  const groupAssigned = mainIntake || getProjectAssignedSubstationId(state.projectName, id);
  const mapping = getTransformerMappingForDevice(id);
  const mappedSide = mapping?.htDeviceId === id ? "HT" : mapping?.lvDeviceId === id ? "LV" : "";
  const side = (mainIntake ? getProjectAssignedMainIntakeSide(state.projectName, id)
    : getProjectAssignedSubstationSide(state.projectName, id)) || mappedSide;
  if (groupAssigned && side) {
    const context = mainIntake ? MAIN_INTAKE_VOLTAGE_CONTEXT : SUBSTATION_VOLTAGE_CONTEXT;
    return side === "HT" ? context.hvClass : context.lvClass;
  }
  const device = getDeviceRecordById(id);
  return [device?.name, device?.description, device?.label]
    .map(inferVoltageClassFromText).find(Boolean) || "";
}

function getAnalyticsTrendSamples(deviceTable, metric) {
  const scale = Number.isFinite(metric?.scale) ? metric.scale : 1;
  return (Array.isArray(deviceTable?.rows) ? deviceTable.rows : [])
    .map((row) => {
      const metrics = { ...row, ...buildDerivedNominalMetrics(row) };
      const rawValue = metric?.key === "V_AVG"
        ? getLineVoltageDisplayValue(metrics).value : parseNumericValue(metrics?.[metric?.key]);
      return {
        capturedAt: row?._capturedAt,
        value: Number.isFinite(rawValue) ? rawValue * scale : Number.NaN,
      };
    })
    .filter((sample) => sample.capturedAt && Number.isFinite(sample.value));
}

function resolveAnalyticsTrendMetric(deviceTable, metric) {
  const unitColumn = String(metric?.unitColumn || "").trim();
  if (!unitColumn) return metric;
  const sourceRow = (Array.isArray(deviceTable?.rows) ? deviceTable.rows : []).find((row) =>
    String(row?.[unitColumn] || "").trim()
  );
  const sourceUnit = String(sourceRow?.[unitColumn] || "").trim();
  return sourceUnit ? { ...metric, unit: sourceUnit } : metric;
}

function syncAnalyticsTrendRangeControls() {
  analyticsTrendRangeSelect.value = state.analyticsTrendRange;
  analyticsTrendIntervalSelect.value = state.analyticsTrendInterval;
  analyticsTrendStartDate.value = state.analyticsTrendStartDate;
  analyticsTrendEndDate.value = state.analyticsTrendEndDate;
  document.querySelectorAll(".analytics-trend-custom").forEach((control) => {
    control.classList.toggle("hidden", state.analyticsTrendRange !== "custom");
  });
  loadAnalyticsTrendButton.classList.toggle("hidden", state.analyticsTrendRange === "report");
  loadAnalyticsTrendButton.disabled = state.analyticsTrendLoading || !state.analyticsDeviceId || !state.analyticsMetricKey;
  loadAnalyticsTrendButton.textContent = state.analyticsTrendLoading ? "Loading..." : "Load Trends";
}

function getAnalyticsTrendCacheKey(deviceId, metricKey, bounds, interval = "auto") {
  return [state.projectName, deviceId, metricKey, bounds.startDate, bounds.endDate, interval].join("::");
}

async function loadSelectedAnalyticsTrend() {
  if (state.analyticsTrendLoading || !state.reportSession) return;
  const bounds = getParameterTrendRangeBounds(
    state.analyticsTrendRange, state.analyticsTrendStartDate, state.analyticsTrendEndDate
  );
  const metric = ANALYTICS_TREND_METRICS.find((item) => item.key === state.analyticsMetricKey);
  const deviceId = state.analyticsDeviceId;
  if (!bounds || !metric || !deviceId) {
    analyticsTrendMessage.textContent = "Select a device, parameter, and valid trend date range.";
    return;
  }
  const interval = state.analyticsTrendRange === "custom" ? state.analyticsTrendInterval : "auto";
  if (!buildRangedParameterTrend([], bounds, interval)) {
    analyticsTrendMessage.textContent = "Hourly charts support a maximum of 31 days.";
    return;
  }
  const cacheKey = getAnalyticsTrendCacheKey(deviceId, metric.key, bounds, interval);
  if (state.analyticsTrendCache.has(cacheKey)) {
    renderAnalyticsPage();
    return;
  }
  state.analyticsTrendLoading = true;
  syncAnalyticsTrendRangeControls();
  analyticsTrendMessage.textContent = "Loading selected trend range from GridVis...";
  let loadError = "";
  try {
    const samples = await fetchAnalyticsComparisonSamples(
      state.projectName, deviceId, metric, bounds,
      interval === "hour" || (interval === "auto" && bounds.startDate === bounds.endDate) ? "day" : "month"
    );
    state.analyticsTrendCache.set(cacheKey, samples);
  } catch (error) {
    loadError = `Trend request failed. ${error.message}`;
  } finally {
    state.analyticsTrendLoading = false;
    renderAnalyticsPage();
    if (loadError) analyticsTrendMessage.textContent = loadError;
  }
}

function resetAnalyticsComparisonPeriods() {
  state.analyticsPrimaryPeriod = "";
  state.analyticsComparisonPeriod = "";
}

function syncAnalyticsComparisonControls(samples) {
  const granularity = ["day", "month", "year"].includes(state.analyticsComparisonGranularity)
    ? state.analyticsComparisonGranularity
    : "month";
  state.analyticsComparisonGranularity = granularity;
  analyticsComparisonGranularitySelect.value = granularity;

  const inputType = granularity === "year" ? "number" : granularity === "day" ? "date" : "month";
  [analyticsPrimaryPeriodInput, analyticsComparisonPeriodInput].forEach((input) => {
    if (input.type !== inputType) input.type = inputType;
    if (granularity === "year") {
      input.min = "2000";
      input.max = "2100";
      input.step = "1";
    } else {
      input.removeAttribute("min");
      input.removeAttribute("max");
      input.removeAttribute("step");
    }
  });

  const defaults = getDefaultComparisonPeriods(samples, granularity);
  if (!state.analyticsPrimaryPeriod) state.analyticsPrimaryPeriod = defaults.primaryPeriod;
  if (!state.analyticsComparisonPeriod) state.analyticsComparisonPeriod = defaults.comparisonPeriod;
  analyticsPrimaryPeriodInput.value = state.analyticsPrimaryPeriod;
  analyticsComparisonPeriodInput.value = state.analyticsComparisonPeriod;
  const periodLabel = granularity === "day" ? "Day" : granularity === "year" ? "Year" : "Month";
  analyticsPrimaryPeriodLabel.textContent = `Primary ${periodLabel}`;
  analyticsComparisonPeriodLabel.textContent = `Compare With ${periodLabel}`;
  loadAnalyticsComparisonButton.disabled = state.analyticsComparisonLoading;
  loadAnalyticsComparisonButton.textContent = state.analyticsComparisonLoading
    ? "Loading..."
    : "Load Comparison";
}

function getAnalyticsComparisonCacheKey(deviceId, metricKey, granularity, period) {
  return [state.projectName, deviceId, metricKey, granularity, period].map(String).join("::");
}

function getAnalyticsComparisonSamples(reportSamples, deviceId, metricKey) {
  const samples = [...(Array.isArray(reportSamples) ? reportSamples : [])];
  [state.analyticsPrimaryPeriod, state.analyticsComparisonPeriod].forEach((period) => {
    const key = getAnalyticsComparisonCacheKey(
      deviceId,
      metricKey,
      state.analyticsComparisonGranularity,
      period
    );
    const cached = state.analyticsComparisonCache.get(key);
    if (Array.isArray(cached)) samples.push(...cached);
  });
  const seen = new Set();
  return samples.filter((sample) => {
    const key = `${sample?.capturedAt}|${sample?.value}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function loadSelectedAnalyticsComparison() {
  if (state.analyticsComparisonLoading || !state.reportSession) return;
  const metric = ANALYTICS_TREND_METRICS.find((item) => item.key === state.analyticsMetricKey);
  const deviceId = state.analyticsDeviceId;
  const periods = [state.analyticsPrimaryPeriod, state.analyticsComparisonPeriod];
  const bounds = periods.map((period) =>
    getComparisonPeriodBounds(state.analyticsComparisonGranularity, period)
  );
  if (!metric || !deviceId || bounds.some((item) => !item)) {
    analyticsTrendMessage.textContent = "Select a device, parameter, and two valid periods.";
    return;
  }

  state.analyticsComparisonLoading = true;
  syncAnalyticsComparisonControls([]);
  analyticsTrendMessage.textContent = "Loading selected comparison periods from GridVis...";
  let loadError = "";
  try {
    for (let index = 0; index < periods.length; index += 1) {
      const cacheKey = getAnalyticsComparisonCacheKey(
        deviceId,
        metric.key,
        state.analyticsComparisonGranularity,
        periods[index]
      );
      if (state.analyticsComparisonCache.has(cacheKey)) continue;
      const samples = await fetchAnalyticsComparisonSamples(
        state.projectName,
        deviceId,
        metric,
        bounds[index],
        state.analyticsComparisonGranularity
      );
      state.analyticsComparisonCache.set(cacheKey, samples);
    }
  } catch (error) {
    loadError = `Comparison request failed. ${error.message}`;
  } finally {
    state.analyticsComparisonLoading = false;
    renderAnalyticsPage();
    if (loadError) analyticsTrendMessage.textContent = loadError;
  }
}

async function fetchAnalyticsComparisonSamples(projectName, deviceId, metric, bounds, granularity) {
  const descriptions = await fetchDeviceValueDescriptions(projectName, deviceId);
  const requestSpecs = selectAnalyticsRequestSpecs(
    buildNominalRequestSpecsForDevice(descriptions, { fallbackToLegacyExtraMetrics: true }),
    metric.key
  );
  if (!requestSpecs.length) {
    throw new Error(`${metric.label} is not exposed by the selected device.`);
  }

  const filters = {
    type: "histvalues",
    range: "custom",
    startDate: bounds.startDate,
    endDate: bounds.endDate,
    timebase: granularity === "day" ? 3600 : 86400,
    malaysiaDaily: true,
  };
  const tasks = requestSpecs.map((requestSpec) => async () => {
    const requestUrl = buildHistoryUrl(projectName, deviceId, filters, {
      metric: requestSpec.queryValue,
      phase: requestSpec.phase,
    });
    if (filters.timebase === 86400) {
      return fetchNominalReportReadings(requestUrl, projectName, deviceId, filters,
        requestSpec.queryValue, requestSpec.metricName, requestSpec.phase, requestSpec.nativeTimebases);
    }
    const xmlText = await getText(requestUrl, "application/xml");
    return normalizeNominalValueXml(xmlText, deviceId, requestSpec.metricName, requestSpec.phase);
  });
  const settled = await runTaskPool(tasks, { concurrency: 6 });
  if (settled.every((item) => item.status === "rejected")) {
    throw settled[0].reason;
  }
  const readings = choosePowerFactorReadings(settled
    .filter((item) => item.status === "fulfilled")
    .flatMap((item) => item.value));
  if (!readings.length) return [];
  return buildAnalyticsSamplesFromReadings(readings, metric);
}

function selectAnalyticsRequestSpecs(requestSpecs, metricKey) {
  const requiredMetricNames =
    metricKey === "V_AVG" || metricKey === "V_UNBALANCE"
      ? new Set(["U_Effective"])
      : metricKey === "A_AVG" || metricKey === "A_UNBALANCE"
        ? new Set(["I_Effective"])
        : new Set([metricKey]);
  return dedupeNominalRequestSpecs(
    (Array.isArray(requestSpecs) ? requestSpecs : []).filter((spec) =>
      requiredMetricNames.has(spec.metricName)
    )
  );
}

function buildAnalyticsSamplesFromReadings(readings, metric) {
  const byTimestamp = new Map();
  (Array.isArray(readings) ? readings : []).forEach((reading) => {
    const capturedAt = String(reading?.capturedAt || "");
    if (!capturedAt) return;
    if (!byTimestamp.has(capturedAt)) byTimestamp.set(capturedAt, {});
    Object.assign(byTimestamp.get(capturedAt), reading.metrics || {});
  });
  const scale = Number.isFinite(metric?.scale) ? metric.scale : 1;
  return Array.from(byTimestamp.entries()).flatMap(([capturedAt, sourceMetrics]) => {
    const metrics = { ...sourceMetrics, ...buildDerivedNominalMetrics(sourceMetrics) };
    const value = metric.key === "V_AVG" ? getLineVoltageDisplayValue(metrics).value : parseNumericValue(metrics[metric.key]);
    return Number.isFinite(value) ? [{ capturedAt, value: value * scale }] : [];
  });
}

function renderAnalyticsOperationalViews(records, events) {
  const heatmap = buildComplianceHeatmap(records, {
    scopeKey: state.analyticsScopeKey,
    maxDays: 31,
  });
  renderAnalyticsComplianceHeatmap(heatmap);
  renderAnalyticsDeviceRanking(
    buildDeviceRankings(records, { scopeKey: state.analyticsScopeKey })
  );
  const pq = state.analyticsYearPq;
  const scopedEvents = (pq?.events || []).filter((event) => state.analyticsScopeKey === "all" ||
    buildScopeKey(event.groupType, event.groupName) === state.analyticsScopeKey);
  analyticsPqPanel.classList.toggle("hidden", !pq || pq.loading || !scopedEvents.length);
  analyticsPqStatus.textContent = !pq || pq.loading
    ? "Loading power-quality event history for the selected devices..."
    : pq.failedDevices?.length
      ? `Power-quality data incomplete. Failed devices: ${pq.failedDevices.map(formatPqFailedDevice).join(", ")}.` +
        (!scopedEvents.length ? " No events were detected in the successful requests for this scope." : "")
      : !scopedEvents.length ? "No power-quality events detected in this scope during the last 12 months." : "";
  if (!pq || pq.loading) {
    analyticsPqLegend.innerHTML = "";
    analyticsPqTimeline.innerHTML = '<div class="analytics-compact-empty">Loading power-quality events...</div>';
    analyticsPqMessage.textContent = "Loading the latest 12 calendar months for report-selected devices.";
  } else if (pq.failed === pq.total) {
    analyticsPqLegend.innerHTML = "";
    analyticsPqTimeline.innerHTML = '<div class="analytics-compact-empty">Power-quality events unavailable.</div>';
    analyticsPqMessage.textContent = `All ${pq.total} device requests failed.`;
  } else {
    const monthlyEvents = pq.events.map((event) => ({ ...event, capturedAt: `${event.capturedAt.slice(0, 7)}-01` }));
    renderAnalyticsPowerQualityTimeline(buildPowerQualityTimeline(monthlyEvents, {
      scopeKey: state.analyticsScopeKey, dates: pq.months, maxDays: 12,
    }));
    analyticsPqMessage.textContent += ` Latest 12 calendar months; ${pq.total - pq.failed}/${pq.total} devices loaded.` +
      (pq.failed ? ` Warning: ${pq.failed} device request(s) failed; results are incomplete.` : "");
  }
  renderAnalyticsLoadProfile();
}

function renderAnalyticsComplianceHeatmap(heatmap) {
  const dates = Array.isArray(heatmap?.dates) ? heatmap.dates : [];
  const rows = Array.isArray(heatmap?.rows) ? heatmap.rows : [];
  if (!dates.length || !rows.length) {
    analyticsComplianceHeatmap.innerHTML = '<div class="analytics-compact-empty">No dated compliance rows are available in this scope.</div>';
    analyticsHeatmapMessage.textContent = "Generate a multi-day historical values report to populate the heatmap.";
    return;
  }

  const dateHeaders = dates.map((date) => {
    const parsed = new Date(`${date}T00:00:00`);
    const shortLabel = new Intl.DateTimeFormat("en-MY", { day: "2-digit", month: "short" }).format(parsed);
    return `<th title="${escapeHtml(date)}"><span>${escapeHtml(shortLabel)}</span></th>`;
  }).join("");
  const body = rows.map((row) => {
    const cells = row.statuses.map((status, index) => `
      <td>
        <span class="analytics-heatmap-cell ${escapeHtml(status)}" title="${escapeHtml(`${row.deviceName} | ${dates[index]} | ${status}`)}">
          <span class="sr-only">${escapeHtml(status)}</span>
        </span>
      </td>
    `).join("");
    return `
      <tr>
        <th scope="row"><strong>${escapeHtml(row.deviceName)}</strong><span>${escapeHtml(row.groupName)}</span></th>
        ${cells}
      </tr>
    `;
  }).join("");

  analyticsComplianceHeatmap.innerHTML = `
    <table class="analytics-heatmap-table">
      <thead><tr><th>Device</th>${dateHeaders}</tr></thead>
      <tbody>${body}</tbody>
    </table>
  `;
  analyticsHeatmapMessage.textContent = `${rows.length} device(s) across ${dates.length} available day(s). Red overrides yellow and green when multiple readings share a day.`;
}

function renderAnalyticsDeviceRanking(rankings) {
  const safeRankings = Array.isArray(rankings) ? rankings.slice(0, 12) : [];
  if (!safeRankings.length) {
    analyticsDeviceRanking.innerHTML = '<div class="analytics-compact-empty">No ranked devices are available in this scope.</div>';
    return;
  }

  analyticsDeviceRanking.innerHTML = safeRankings.map((device, index) => {
    const rate = Number.isFinite(device.performanceScore) ? device.performanceScore : 0;
    const rateLabel = Number.isFinite(device.performanceScore)
      ? `${device.performanceScore.toFixed(1)}%`
      : "N/A";
    const severityClass = device.fail > 0 ? "fail" : device.warning > 0 ? "warning" : "pass";
    return `
      <article class="analytics-ranking-row ${severityClass}">
        <span class="analytics-ranking-index">${index + 1}</span>
        <div class="analytics-ranking-main">
          <div class="analytics-ranking-label">
            <span><strong>${escapeHtml(device.deviceName)}</strong><small>${escapeHtml(device.groupName)}</small></span>
            <strong title="Weighted health score">${escapeHtml(rateLabel)}</strong>
          </div>
          <div class="analytics-ranking-track"><span style="width:${Math.max(0, Math.min(100, rate))}%"></span></div>
          <span class="analytics-ranking-note">${device.fail} failed, ${device.warning} warning, ${device.evaluated} evaluated</span>
        </div>
      </article>
    `;
  }).join("");
}

function renderAnalyticsPowerQualityTimeline(timeline) {
  const palette = ["#0f766e", "#d97706", "#b42318", "#2563eb", "#7c3aed", "#64748b"];
  const types = Array.isArray(timeline?.types) ? timeline.types : [];
  const days = Array.isArray(timeline?.days) ? timeline.days : [];
  analyticsPqLegend.innerHTML = types.map((entry, index) => `
    <span><i style="background:${palette[index % palette.length]}"></i>${escapeHtml(entry.type)} (${entry.count})</span>
  `).join("");

  if (!timeline?.total || !days.length) {
    analyticsPqTimeline.innerHTML = '<div class="analytics-compact-empty">No power-quality events were recorded in this scope.</div>';
    analyticsPqMessage.textContent = days.length
      ? `${days.length} month(s) checked with no recorded events.`
      : "No event history is available.";
    return;
  }

  const maxTotal = Math.max(1, timeline.maxDailyTotal || 1);
  analyticsPqTimeline.innerHTML = `
    <div class="analytics-pq-days" style="--timeline-days:${days.length}">
      ${days.map((day) => {
        const segments = types.map((entry, index) => {
          const count = Number(day.counts?.[entry.type] || 0);
          if (!count) return "";
          return `<span style="height:${(count / day.total) * 100}%;background:${palette[index % palette.length]}" title="${escapeHtml(`${entry.type}: ${count}`)}"></span>`;
        }).join("");
        const dateLabel = new Intl.DateTimeFormat("en-MY", { month: "short", year: "2-digit" })
          .format(new Date(`${day.date}T00:00:00`));
        return `
          <div class="analytics-pq-day" title="${escapeHtml(`${day.date}: ${day.total} event(s)`)}">
            <strong>${day.total || ""}</strong>
            <div class="analytics-pq-bar" style="height:${Math.max(day.total ? 8 : 0, (day.total / maxTotal) * 126)}px">${segments}</div>
            <span>${escapeHtml(dateLabel)}</span>
          </div>
        `;
      }).join("")}
    </div>
  `;
  analyticsPqMessage.textContent = `${timeline.total} event(s) across ${days.filter((day) => day.total > 0).length} affected month(s).`;
}

async function loadAnalyticsYearPowerQuality() {
  const session = state.reportSession;
  if (!session || state.analyticsYearPq) return;
  const ids = [...new Set(session.deviceIds.map(String))];
  const now = new Date();
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kuala_Lumpur", year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const [year, month] = today.split("-").map(Number);
  const months = Array.from({ length: 12 }, (_, index) => {
    const date = new Date(Date.UTC(year, month - 12 + index, 1));
    return date.toISOString().slice(0, 10);
  });
  const result = { loading: true, events: [], months, total: ids.length, failed: 0, failedDevices: [] };
  state.analyticsYearPq = result;
  const filters = { type: "hist-events", range: "custom", startDate: months[0], endDate: today, malaysiaDaily: true };
  const settled = await runTaskPool(ids.map((deviceId) => async () => {
    const url = buildHistoryUrl(session.projectName, deviceId, filters);
    const payload = await getHistoricalEventsJson(url);
    return normalizeHistoricalEvents(payload, deviceId).filter(isPowerQualityEvent).map((reading) => {
      const id = String(reading.deviceId);
      const mainIntake = isDeviceAssignedToMainIntake(id);
      return {
        deviceId: id,
        groupType: mainIntake ? "main-intake" : "substation",
        groupName: getDeviceReportCategory(id),
        capturedAt: formatTimestamp(reading.capturedAt, "Asia/Kuala_Lumpur"),
        eventType: reading.metrics.EventType || reading.metrics.Event || "Other",
      };
    });
  }), { concurrency: 8 });
  if (state.reportSession !== session || state.analyticsYearPq !== result) return;
  result.failedDevices = collectFailedEventDevices(settled, ids);
  result.failed = result.failedDevices.length;
  result.events = settled.filter((item) => item.status === "fulfilled").flatMap((item) => item.value);
  result.loading = false;
  if (state.activeResultTab === "analytics") renderAnalyticsPage();
}

function renderAnalyticsLoadProfile() {
  const deviceTables = getAnalyticsTrendDeviceTables();
  const selectedTable = deviceTables.find(
    (table) => String(table?.deviceId || "") === state.analyticsDeviceId
  );
  const loadMetric = ANALYTICS_TREND_METRICS.find((metric) => metric.key === "LOAD_PERCENT");
  const profile = buildHourlyLoadProfile(getAnalyticsTrendSamples(selectedTable, loadMetric));
  analyticsLoadProfileChart.closest(".analytics-load-panel").classList.toggle("hidden", !selectedTable || !profile.sampleCount);
  analyticsLoadProfileTitle.textContent = selectedTable
    ? `${selectedTable.label || getDeviceDisplayName(selectedTable.deviceId)} | Load by hour`
    : "Select a device with load data";

  if (!selectedTable || !profile.sampleCount) {
    analyticsLoadProfileLegend.innerHTML = "";
    renderAnalyticsChartEmpty(analyticsLoadProfileChart, "No load samples are available for the selected device.");
    analyticsLoadProfileMessage.textContent = "The profile uses LOAD_PERCENT readings retained in the generated report.";
    return;
  }

  const xLabels = profile.hours.map((entry) => String(entry.hour).padStart(2, "0"));
  const averageValues = profile.hours.map((entry) => entry.average);
  const latestValues = profile.hours.map((entry) => entry.latest);
  const previousValues = profile.hours.map((entry) => entry.previous);
  const ranges = profile.hours.map((entry) => ({ min: entry.min, max: entry.max }));
  const hasLatest = latestValues.some(Number.isFinite);
  const hasPrevious = previousValues.some(Number.isFinite);
  const series = [{ label: "Range average", color: "#0f766e", values: averageValues }];
  if (hasLatest) series.push({ label: profile.latestDate, color: "#1d4ed8", values: latestValues });
  if (hasPrevious) series.push({ label: profile.previousDate, color: "#d97706", values: previousValues });

  analyticsLoadProfileLegend.innerHTML = `
    <span><i class="analytics-line-key"></i>Range average</span>
    ${hasLatest ? `<span><i class="analytics-line-key latest"></i>${escapeHtml(profile.latestDate)}</span>` : ""}
    ${hasPrevious ? `<span><i class="analytics-line-key previous"></i>${escapeHtml(profile.previousDate)}</span>` : ""}
  `;
  renderAnalyticsLineChart(analyticsLoadProfileChart, {
    ariaLabel: `24-hour load profile for ${selectedTable.label || selectedTable.deviceId}`,
    xLabels,
    series,
    ranges,
    decimals: 1,
    unit: "%",
    compactHourLabels: true,
  });

  const populatedHours = profile.hours.filter((entry) => entry.count > 0).length;
  analyticsLoadProfileMessage.textContent = populatedHours > 1
    ? `${profile.sampleCount} load reading(s) distributed across ${populatedHours} hour(s); whiskers show the generated-range minimum and maximum.`
    : `${profile.sampleCount} load reading(s), but only ${populatedHours} hour is represented. Configure a sub-daily GridVis timebase for a complete 24-hour profile.`;
}

function renderAnalyticsChartEmpty(container, message) {
  container.innerHTML = `<div class="analytics-chart-empty">${escapeHtml(message)}</div>`;
}

function renderAnalyticsLineChart(container, options) {
  const width = 760;
  const height = 300;
  const margin = { top: 24, right: 20, bottom: 42, left: 64 };
  const plotWidth = width - margin.left - margin.right;
  const plotHeight = height - margin.top - margin.bottom;
  const xLabels = Array.isArray(options?.xLabels) ? options.xLabels : [];
  const series = Array.isArray(options?.series) ? options.series : [];
  const ranges = Array.isArray(options?.ranges) ? options.ranges : [];
  const thresholds = (Array.isArray(options?.thresholds) ? options.thresholds : []).map((item) => typeof item === "number" ? { value: item, label: "Voltage limit", level: "critical" } : item).filter((item) => Number.isFinite(item?.value));
  const measuredValues = [
    ...series.flatMap((item) => item.values || []),
    ...ranges.flatMap((range) => [range?.min, range?.max]),
  ].filter(Number.isFinite);
  if (!measuredValues.length || !xLabels.length) {
    renderAnalyticsChartEmpty(container, "No values are available for this chart period.");
    return;
  }
  const values = [...measuredValues, ...thresholds.map((item) => item.value)];

  let yMin = Math.min(...values);
  let yMax = Math.max(...values);
  const rawSpan = yMax - yMin;
  const padding = rawSpan > 0 ? rawSpan * 0.12 : Math.max(Math.abs(yMax) * 0.08, 1);
  yMin -= padding;
  yMax += padding;
  const ySpan = yMax - yMin || 1;
  const xAt = (index) => margin.left + (xLabels.length === 1 ? plotWidth / 2 : (index / (xLabels.length - 1)) * plotWidth);
  const yAt = (value) => margin.top + ((yMax - value) / ySpan) * plotHeight;
  const formatValue = (value) => `${Number(value).toFixed(options?.decimals ?? 2)}${options?.unit ? ` ${options.unit}` : ""}`;
  const grid = [];
  for (let index = 0; index < 5; index += 1) {
    const ratio = index / 4;
    const y = margin.top + ratio * plotHeight;
    const value = yMax - ratio * ySpan;
    grid.push(`<line x1="${margin.left}" y1="${y}" x2="${width - margin.right}" y2="${y}" class="analytics-chart-gridline"/>`);
    grid.push(`<text x="${margin.left - 10}" y="${y + 4}" text-anchor="end" class="analytics-chart-axis-label">${escapeHtml(formatValue(value))}</text>`);
  }

  const labelStep = options?.compactDayLabels ? 5 : options?.compactHourLabels ? 3 : 1;
  const xAxisLabels = xLabels.map((label, index) => {
    const compactLabels = options?.compactDayLabels || options?.compactHourLabels;
    const show = !compactLabels || index === 0 || index === xLabels.length - 1 || index % labelStep === 0;
    return show
      ? `<text x="${xAt(index)}" y="${height - 14}" text-anchor="middle" class="analytics-chart-axis-label">${escapeHtml(label)}</text>`
      : "";
  }).join("");

  const rangeMarks = ranges.map((range, index) => {
    if (!Number.isFinite(range?.min) || !Number.isFinite(range?.max)) return "";
    const x = xAt(index);
    return `<g class="analytics-chart-range"><line x1="${x}" y1="${yAt(range.max)}" x2="${x}" y2="${yAt(range.min)}"/><line x1="${x - 4}" y1="${yAt(range.max)}" x2="${x + 4}" y2="${yAt(range.max)}"/><line x1="${x - 4}" y1="${yAt(range.min)}" x2="${x + 4}" y2="${yAt(range.min)}"/></g>`;
  }).join("");

  const thresholdMarks = thresholds.map(({ value, label, level }) =>
    `<line x1="${margin.left}" y1="${yAt(value)}" x2="${width - margin.right}" y2="${yAt(value)}" stroke="${level === "warning" ? "#b76a00" : "#b42318"}" stroke-width="2" stroke-dasharray="6 5"><title>${escapeHtml(`${label || "Threshold"}: ${formatValue(value)}`)}</title></line>`
  ).join("");

  const seriesMarkup = series.map((item) => {
    const points = Array.isArray(item.values) ? item.values : [];
    let path = "";
    let open = false;
    points.forEach((value, index) => {
      if (!Number.isFinite(value)) {
        open = false;
        return;
      }
      path += `${open ? " L" : " M"}${xAt(index).toFixed(2)} ${yAt(value).toFixed(2)}`;
      open = true;
    });
    const circles = points.map((value, index) => Number.isFinite(value)
      ? `<circle cx="${xAt(index)}" cy="${yAt(value)}" r="4" fill="${item.color}" class="analytics-chart-point"><title>${escapeHtml(`${item.label} | ${xLabels[index]} | ${formatValue(value)}`)}</title></circle>`
      : "").join("");
    return `<path d="${path.trim()}" fill="none" stroke="${item.color}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>${circles}`;
  }).join("");

  container.innerHTML = `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(options?.ariaLabel || "Parameter trend chart")}">
      ${grid.join("")}
      <line x1="${margin.left}" y1="${margin.top + plotHeight}" x2="${width - margin.right}" y2="${margin.top + plotHeight}" class="analytics-chart-axis"/>
      ${xAxisLabels}
      ${rangeMarks}
      ${thresholdMarks}
      ${seriesMarkup}
    </svg>
  `;
}

function appendAnalyticsCell(row, value, className = "") {
  const cell = document.createElement("td");
  cell.textContent = value ?? "";
  if (className) cell.className = className;
  row.appendChild(cell);
}

function appendAnalyticsRateCell(row, rate) {
  const cell = document.createElement("td");
  const safeRate = Number.isFinite(rate) ? Math.min(100, Math.max(0, rate)) : 0;
  cell.innerHTML = `
    <div class="analytics-rate">
      <span class="analytics-rate-track"><span class="analytics-rate-fill" style="width: ${safeRate}%"></span></span>
      <strong>${formatAnalyticsRate(rate)}</strong>
    </div>
  `;
  row.appendChild(cell);
}

function getLatestAnalyticsRecords() {
  return [...state.latestReportRows, ...state.latestMainIntakeRows]
    .map((row) => row?._analytics
      ? {
          ...row._analytics,
          capturedAt: row?.Date || row?._capturedAt || state.reportSession?.generatedAt || "",
        }
      : null)
    .filter(Boolean);
}

function getLatestAnalyticsEvents() {
  return state.latestPowerQualityRows.map((row) => {
    const deviceId = String(row?._deviceId || "").trim();
    const isMainIntake = isDeviceAssignedToMainIntake(deviceId);
    return {
      deviceId,
      deviceName: String(row?.Device || getDeviceDisplayName(deviceId)),
      groupType: isMainIntake ? "main-intake" : "substation",
      groupName: String(row?.Category || "Unassigned"),
      capturedAt: String(row?._capturedAt || [row?.Date, row?.["Start Time"]].filter(Boolean).join(" ")),
      eventType: String(row?.["Event Type"] || "Other"),
      durationMs: parseNumericValue(row?.["Duration (ms)"]),
      phase: String(row?.Phase || ""),
    };
  });
}

function buildAnalyticsRecordMetadataFromCellClasses(
  deviceId,
  deviceName,
  groupType,
  groupName,
  cellClasses
) {
  const metricStatuses = {};
  REPORT_METRIC_COLUMNS.forEach((metric) => {
    metricStatuses[metric] = getAnalyticsStatusFromCellClass(cellClasses?.[metric]);
  });
  return { deviceId, deviceName, groupType, groupName, metricStatuses };
}

function buildAnalyticsRecordMetadata(deviceId, deviceName, groupType, groupName, complianceByMetric) {
  const metricStatuses = Object.fromEntries(
    REPORT_METRIC_COLUMNS.map((metric) => [metric, "unavailable"])
  );
  Object.entries(complianceByMetric || {}).forEach(([metric, compliance]) => {
    metricStatuses[metric] = getAnalyticsStatusFromCompliance(compliance);
  });
  return {
    deviceId: String(deviceId || ""),
    deviceName: String(deviceName || ""),
    groupType: String(groupType || ""),
    groupName: String(groupName || "Unassigned"),
    metricStatuses,
  };
}

function getAnalyticsStatusFromCompliance(compliance) {
  if (!compliance?.available) return "unavailable";
  if (!compliance.pass) return "fail";
  return compliance.warning ? "warning" : "pass";
}

function getAnalyticsStatusFromCellClass(className) {
  const classes = String(className || "").split(/\s+/);
  if (classes.includes("value-fail")) return "fail";
  if (classes.includes("value-warn")) return "warning";
  if (classes.includes("value-pass")) return "pass";
  return "unavailable";
}

function formatAnalyticsRate(rate) {
  return Number.isFinite(rate) ? `${rate.toFixed(1)}%` : "N/A";
}

function formatAnalyticsGroupType(groupType) {
  return groupType === "main-intake" ? "Main Intake" : groupType === "substation" ? "Substation" : "Group";
}

function getSelectedRangeLabel() {
  const selectedOption = timeRangeSelect.options[timeRangeSelect.selectedIndex];
  if (state.selectedTimeRange === "custom" && customStartDate.value && customEndDate.value) {
    return `${customStartDate.value} to ${customEndDate.value}`;
  }
  return selectedOption?.textContent || state.selectedTimeRange;
}

function readBillingTariffInputs() {
  state.billingTariff = {
    currency: billingCurrencySelect.value || "MYR",
    useTou: billingRateModeSelect.value === "tou",
    touDataAvailable: state.billingTariff?.touDataAvailable === true,
    energyRate: billingEnergyRateInput.value,
    peakEnergyRate: billingPeakRateInput.value,
    offPeakEnergyRate: billingOffPeakRateInput.value,
    exportRate: billingExportRateInput.value,
    demandRate: billingDemandRateInput.value,
    fixedCharge: billingFixedChargeInput.value,
    minimumCharge: state.billingTariff?.minimumCharge || 0,
    taxPercent: billingTaxInput.value,
    afaRate: finiteConfigNumber(billingAfaRateInput.value) / 100,
    peakStartTime: state.billingTariff?.peakStartTime || "08:00",
    peakEndTime: state.billingTariff?.peakEndTime || "22:00",
    peakDays: state.billingTariff?.peakDays || [1, 2, 3, 4, 5],
    sourceLabel: state.billingTariff?.sourceLabel || "Session values",
  };
}

function getEffectiveBillingTariff(projectName) {
  const config = getProjectBillingConfiguration(projectName);
  return {
    currency: config.currency,
    useTou: config.useTou,
    touDataAvailable: Number(state.billingDataTimebase) > 0 && Number(state.billingDataTimebase) <= 900,
    energyRate: config.flatEnergyRate,
    peakEnergyRate: config.peakEnergyRate,
    offPeakEnergyRate: config.offPeakEnergyRate,
    exportRate: config.exportRate,
    demandRate: config.demandRate,
    fixedCharge: config.fixedCharge,
    minimumCharge: config.minimumCharge,
    taxPercent: config.taxPercent,
    afaRate: config.afaRateSen / 100,
    peakStartTime: config.peakStartTime,
    peakEndTime: config.peakEndTime,
    peakDays: config.peakDays,
    sourceLabel: `Project tariff: ${config.tariffName}`,
  };
}

function applyEffectiveBillingTariffToInputs(projectName) {
  const tariff = getEffectiveBillingTariff(projectName);
  state.billingTariff = tariff;
  billingCurrencySelect.value = tariff.currency;
  billingRateModeSelect.value = tariff.useTou ? "tou" : "flat";
  billingEnergyRateInput.value = tariff.energyRate;
  billingPeakRateInput.value = tariff.peakEnergyRate;
  billingOffPeakRateInput.value = tariff.offPeakEnergyRate;
  billingExportRateInput.value = tariff.exportRate;
  billingDemandRateInput.value = tariff.demandRate;
  billingFixedChargeInput.value = tariff.fixedCharge;
  billingTaxInput.value = tariff.taxPercent;
  billingAfaRateInput.value = Number((finiteConfigNumber(tariff.afaRate) * 100).toFixed(6));
}

function buildBillingMeterSeries() {
  const intervalRowsByDevice = buildBillingRowsByDevice(state.latestBillingReadings);
  const useIntervalRows = intervalRowsByDevice.size > 0;
  const projectName = state.reportSession?.projectName || state.projectName;
  return (Array.isArray(state.latestDeviceTables) ? state.latestDeviceTables : []).map((deviceTable) => {
    const deviceId = String(deviceTable?.deviceId || "");
    const mainIntake = isDeviceAssignedToMainIntake(deviceId, projectName);
    const groupType = mainIntake ? "main-intake" : "substation";
    const groupName = mainIntake
      ? getProjectAssignedMainIntake(projectName, deviceId)
      : getProjectAssignedSubstation(projectName, deviceId);
    return {
      deviceId,
      deviceName: String(deviceTable?.label || getDeviceDisplayName(deviceId)),
      groupType,
      groupName: groupName || "Unassigned",
      readings: (
        useIntervalRows
          ? intervalRowsByDevice.get(deviceId) || []
          : Array.isArray(deviceTable?.rows) ? deviceTable.rows : []
      ).map((row) => {
        const metrics = { ...row, ...buildDerivedNominalMetrics(row) };
        return {
          capturedAt: row?._capturedAt,
          importMinWh: parseNumericValue(metrics?.ACTIVE_ENERGY_CONSUMED_Min),
          importMaxWh: parseNumericValue(metrics?.ACTIVE_ENERGY_CONSUMED_Max),
          importEnergyUnit: metrics?.ActiveEnergyConsumedUnit,
          exportMinWh: parseNumericValue(metrics?.ACTIVE_ENERGY_SUPPLIED_Min),
          exportMaxWh: parseNumericValue(metrics?.ACTIVE_ENERGY_SUPPLIED_Max),
          exportEnergyUnit: metrics?.ActiveEnergySuppliedUnit,
          activePowerDemandW: parseNumericValue(
            useIntervalRows ? metrics?.POWER_ACTIVE_SUM : metrics?.POWER_ACTIVE_SUM_Max
          ),
          activePowerUnit: metrics?.PowerActiveSumUnit,
          powerFactor: parseNumericValue(metrics?.POWER_FACTOR),
        };
      }),
    };
  });
}

function buildBillingRowsByDevice(readings) {
  const byDevice = new Map();
  (Array.isArray(readings) ? readings : []).forEach((reading) => {
    const deviceId = String(reading?.deviceId || "");
    const capturedAt = String(reading?.capturedAt || "");
    if (!deviceId || !capturedAt) return;
    if (!byDevice.has(deviceId)) byDevice.set(deviceId, new Map());
    const byTimestamp = byDevice.get(deviceId);
    if (!byTimestamp.has(capturedAt)) byTimestamp.set(capturedAt, { _capturedAt: capturedAt });
    Object.assign(byTimestamp.get(capturedAt), reading.metrics || {});
  });
  return new Map(
    Array.from(byDevice.entries()).map(([deviceId, byTimestamp]) => [
      deviceId,
      Array.from(byTimestamp.values()).sort(
        (left, right) => new Date(left._capturedAt).getTime() - new Date(right._capturedAt).getTime()
      ),
    ])
  );
}

function renderBillingAnalytics() {
  readBillingTariffInputs();
  const summary = buildBillingAnalytics(buildBillingMeterSeries(), state.billingTariff);
  state.latestBillingSummary = summary;
  state.latestBillingRows = summary.rows;
  const billingResolution = state.billingDataTimebase
    ? `${formatTimebaseLabel(state.billingDataTimebase)} GridVis intervals`
    : "report aggregate fallback";
  billingContext.textContent = `${state.reportSession?.projectLabel || getProjectDisplayName(state.projectName)} | ${state.reportSession?.rangeLabel || getSelectedRangeLabel()} | ${summary.tariff.sourceLabel} | ${billingResolution} | Estimated values are not stored`;
  renderBillingKpis(summary);
  renderBillingTable(summary);

  const unavailableText = summary.unavailableMeterCount
    ? `${summary.unavailableMeterCount} meter(s) do not expose imported active-energy data for this report.`
    : "All selected meters expose imported active-energy data.";
  const zeroTariff =
    (summary.tariff.useTou
      ? summary.tariff.peakEnergyRate === 0 && summary.tariff.offPeakEnergyRate === 0
      : summary.tariff.energyRate === 0) &&
    summary.tariff.demandRate === 0 &&
    summary.tariff.fixedCharge === 0 &&
    summary.tariff.afaRate === 0;
  const sourceWarning = state.billingDataError
    ? ` Billing data warning: ${state.billingDataError}`
    : "";
  billingAvailabilityMessage.textContent = summary.touBreakdownUnavailable
    ? `ToU rules require 15-minute GridVis intervals. The selected range uses ${billingResolution}, so peak/off-peak charges are withheld.${sourceWarning}`
    : zeroTariff
      ? `${unavailableText} Enter tariff rates and recalculate to estimate charges.${sourceWarning}`
      : `${unavailableText}${sourceWarning}`;
  billingAvailabilityMessage.classList.toggle("warning", summary.unavailableMeterCount > 0 || summary.touBreakdownUnavailable);
  retryBillingButton.classList.toggle("hidden", state.billingLoadStatus !== "error");
}

function renderBillingKpis(summary) {
  const currency = summary?.tariff?.currency || "MYR";
  const cards = [
    {
      label: "Meters with data",
      value: summary.availableMeterCount,
      note: `${summary.unavailableMeterCount} unavailable`,
    },
    {
      label: "Imported energy",
      value: `${formatBillingNumber(summary.totalImportedKwh, 2)} kWh`,
      note: summary.tariff.useTou
        ? `${formatBillingNumber(summary.totalPeakImportedKwh, 2)} peak | ${formatBillingNumber(summary.totalOffPeakImportedKwh, 2)} off-peak`
        : `${formatBillingNumber(summary.totalExportedKwh, 2)} kWh exported`,
      className: "accent",
    },
    {
      label: "Peak demand",
      value: `${formatBillingNumber(summary.peakDemandKw, 2)} kW`,
      note: "Highest selected-meter demand",
    },
    {
      label: "Data coverage",
      value: `${formatBillingNumber(summary.averageCoveragePercent, 1)}%`,
      note: "Average imported-energy coverage",
    },
    {
      label: "Estimated total",
      value: Number.isFinite(summary.totalCharge) ? formatBillingCurrency(summary.totalCharge, currency) : "N/A",
      note: summary.touBreakdownUnavailable ? "Interval GridVis data required for ToU" : summary.tariff.sourceLabel,
      className: "accent",
    },
  ];

  billingKpis.innerHTML = "";
  cards.forEach((card) => {
    const element = document.createElement("article");
    element.className = `analytics-kpi ${card.className || ""}`.trim();
    element.innerHTML = `
      <span class="analytics-kpi-label">${escapeHtml(card.label)}</span>
      <strong class="analytics-kpi-value billing-kpi-value">${escapeHtml(String(card.value))}</strong>
      <span class="analytics-kpi-note">${escapeHtml(card.note)}</span>
    `;
    billingKpis.appendChild(element);
  });
}

function renderBillingTable(summary) {
  billingTableBody.innerHTML = "";
  const rows = Array.isArray(summary?.rows) ? summary.rows : [];
  if (!rows.length) {
    billingTableBody.innerHTML = '<tr class="empty-row"><td colspan="16">No selected meters are available.</td></tr>';
    return;
  }

  rows.forEach((billingRow) => {
    const row = document.createElement("tr");
    if (!billingRow.available) row.classList.add("billing-row-unavailable");
    appendAnalyticsCell(
      row,
      `${formatAnalyticsGroupType(billingRow.groupType)}: ${billingRow.groupName}`
    );
    appendAnalyticsCell(row, billingRow.deviceName);
    appendAnalyticsCell(row, formatBillingOptionalNumber(billingRow.openingKwh, 3));
    appendAnalyticsCell(row, formatBillingOptionalNumber(billingRow.closingKwh, 3));
    appendAnalyticsCell(row, billingRow.available ? formatBillingNumber(billingRow.importedKwh, 3) : "N/A");
    appendAnalyticsCell(row, billingRow.chargeAvailable && summary.tariff.useTou ? formatBillingNumber(billingRow.peakImportedKwh, 3) : "-");
    appendAnalyticsCell(row, billingRow.chargeAvailable && summary.tariff.useTou ? formatBillingNumber(billingRow.offPeakImportedKwh, 3) : "-");
    appendAnalyticsCell(row, billingRow.available ? formatBillingNumber(billingRow.exportedKwh, 3) : "N/A");
    appendAnalyticsCell(row, billingRow.available ? formatBillingNumber(billingRow.maxDemandKw, 3) : "N/A");
    appendAnalyticsCell(row, formatBillingOptionalNumber(billingRow.averagePowerFactor, 3));
    appendAnalyticsCell(row, billingRow.available ? `${formatBillingNumber(billingRow.coveragePercent, 1)}%` : "N/A");
    appendAnalyticsCell(row, billingRow.chargeAvailable ? formatBillingCurrency(billingRow.energyCharge - billingRow.exportCredit, summary.tariff.currency) : "N/A");
    appendAnalyticsCell(row, billingRow.available ? formatBillingCurrency(billingRow.afaCharge, summary.tariff.currency) : "N/A");
    appendAnalyticsCell(row, billingRow.available ? formatBillingCurrency(billingRow.demandCharge, summary.tariff.currency) : "N/A");
    appendAnalyticsCell(row, billingRow.available ? formatBillingCurrency(billingRow.taxAmount, summary.tariff.currency) : "N/A");
    appendAnalyticsCell(row, billingRow.chargeAvailable ? formatBillingCurrency(billingRow.totalCharge, summary.tariff.currency) : "N/A", billingRow.chargeAvailable ? "billing-total-cell" : "");
    billingTableBody.appendChild(row);
  });
}

function formatBillingNumber(value, decimals = 2) {
  return Number.isFinite(value)
    ? new Intl.NumberFormat("en-MY", {
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      }).format(value)
    : "N/A";
}

function formatBillingOptionalNumber(value, decimals = 2) {
  return Number.isFinite(value) ? formatBillingNumber(value, decimals) : "N/A";
}

function formatBillingCurrency(value, currency = "MYR") {
  if (!Number.isFinite(value)) return "N/A";
  try {
    return new Intl.NumberFormat("en-MY", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(value);
  } catch (_error) {
    return `${currency} ${formatBillingNumber(value, 2)}`;
  }
}

function getConfigModuleEntries() {
  return [
    { id: "devices", tab: deviceManagementTab, panel: deviceManagementPanel },
    { id: "substations", tab: substationManagementTab, panel: substationManagementPanel },
    { id: "main-intakes", tab: mainIntakeManagementTab, panel: mainIntakeManagementPanel },
    { id: "transformers", tab: transformerMappingTab, panel: transformerMappingPanel },
    { id: "report-links", tab: reportLinksTab, panel: reportLinksPanel },
    { id: "billing", tab: billingConfigurationTab, panel: billingConfigurationPanel },
    { id: "schedules", tab: scheduledReportsTab, panel: scheduledReportsPanel },
  ];
}

let scheduleDrafts = [];
let scheduleDraftProject = "";
let reportRecipients = [];
let scheduleEditingId = "";
let scheduleSelectedScope = new Set();
let scheduleSelectedRecipients = new Set();

async function testScheduleCollection() {
  const project = state.configProjectName;
  const scheduleId = scheduleEditingId;
  const status = document.getElementById("scheduleCollectionStatus");
  const startDate = document.getElementById("scheduleCollectionStart").value;
  const endDate = document.getElementById("scheduleCollectionEnd").value;
  if (!project || project !== scheduleDraftProject || !scheduleId || !startDate || !endDate) { status.textContent = "Select a saved draft and both dates first."; return; }
  const button = document.getElementById("testScheduleCollection");
  button.disabled = true; status.textContent = "Collecting GridVis data. This may take several minutes...";
  try {
    const result = await requestJson(buildAppApiPath("projects", project, "scheduled-report-collection-test"), { method: "POST", body: { scheduleId, startDate, endDate } });
    if (state.configProjectName !== project || scheduleEditingId !== scheduleId) return;
    const lines = [
      `${result.complete ? "Complete" : "Incomplete"}: ${result.measurementCount} daily metric records; ${result.calculatedCount} calculated device-day records; ${result.eventCount} power-quality events.`,
      ...(result.calculationPreview || []).map((item) => `Device ${item.deviceId} | ${item.capturedAt} | HT ${item.htDeviceId || "N/A"} / LV ${item.lvDeviceId || "N/A"} | Ratio ${item.transformerRatio ?? "N/A"} | Voltage unbalance ${item.voltageUnbalance ?? "N/A"}% | Current unbalance ${item.currentUnbalance ?? "N/A"}%`),
      ...result.failures.map((failure) => `Failed: ${failure.deviceId} ${failure.stage} ${failure.metric || ""}: ${failure.error}`),
      ...result.unavailable.map((item) => `Unavailable: ${item.deviceId} ${item.stage} ${item.metric || ""} ${item.error || ""}`),
      ...result.coverageGaps.map((item) => `Partial: ${item.deviceId} ${item.metric}: ${item.observedHours}/${item.expectedHours} hourly buckets.`),
    ];
    status.replaceChildren(...lines.map((line) => { const paragraph = document.createElement("p"); paragraph.textContent = line; return paragraph; }));
  } catch (error) { if (state.configProjectName === project && scheduleEditingId === scheduleId) status.textContent = `Collection failed: ${error.message}`; }
  finally { button.disabled = false; }
}

async function previewScheduleTime() {
  const project = state.configProjectName;
  const target = document.getElementById("scheduleTimePreview");
  if (!project) { target.textContent = "Select a project first."; return; }
  const body = { frequency: document.getElementById("scheduleFrequency").value, time: document.getElementById("scheduleTime").value, day: Number(document.getElementById("scheduleDay").value) };
  try {
    const result = await requestJson(buildAppApiPath("projects", project, "schedule-time-preview"), { method: "POST", body });
    if (state.configProjectName !== project) return;
    target.textContent = `Next run: ${result.runDate} ${body.time} Malaysia time. Report period: ${result.periodStart} to ${result.periodEnd}. Draft remains disabled.`;
  } catch (error) { target.textContent = `Could not calculate next run: ${error.message}`; }
}

function renderRecipientAddressBook() {
  document.getElementById("recipientAddressBook").value = reportRecipients.join("\n");
  renderScheduleRecipientOptions();
}

function renderScheduleRecipientOptions() {
  const target = document.getElementById("scheduleSavedRecipients");
  const search = document.getElementById("scheduleRecipientSearch").value.trim().toLowerCase();
  target.replaceChildren();
  const emails = [...new Set([...reportRecipients, ...scheduleSelectedRecipients])];
  emails.filter((email) => email.toLowerCase().includes(search)).forEach((email) => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox"; checkbox.checked = scheduleSelectedRecipients.has(email);
    checkbox.addEventListener("change", () => checkbox.checked ? scheduleSelectedRecipients.add(email) : scheduleSelectedRecipients.delete(email));
    label.append(checkbox, document.createTextNode(reportRecipients.includes(email) ? email : `${email} (removed from address book)`));
    target.appendChild(label);
  });
  if (!target.children.length) target.textContent = search ? "No matching recipients." : "No saved recipients.";
}

async function saveRecipientAddressBook() {
  const project = state.configProjectName;
  const status = document.getElementById("scheduleDraftStatus");
  if (!project || project !== scheduleDraftProject) { status.textContent = "Load drafts for the selected project first."; return; }
  const recipients = document.getElementById("recipientAddressBook").value.split(/[\n,;]+/).map((value) => value.trim()).filter(Boolean);
  try {
    const saved = await requestJson(buildAppApiPath("projects", project, "report-recipients"), { method: "PUT", body: { recipients } });
    if (state.configProjectName !== project) return;
    reportRecipients = saved;
    renderRecipientAddressBook();
    status.textContent = "Recipient address book saved. Existing schedule drafts retain their selected addresses.";
  } catch (error) { status.textContent = `Could not save recipients: ${error.message}`; }
}

function renderScheduleScopeOptions() {
  const select = document.getElementById("scheduleScopeIds");
  const kind = document.getElementById("scheduleScopeType").value;
  const search = document.getElementById("scheduleScopeSearch").value.trim().toLowerCase();
  const records = kind === "devices" ? state.configDevices : kind === "substations"
    ? getProjectSubstations(state.configProjectName) : getProjectMainIntakes(state.configProjectName);
  select.replaceChildren();
  const options = (records || []).map((record) => ({ id: String(kind === "devices" ? record.devid : record.id), name: String(kind === "devices" ? record.name || record.devid : record.name) }));
  const known = new Set(options.map((option) => option.id));
  scheduleSelectedScope.forEach((id) => { if (!known.has(id)) options.push({ id, name: `Unavailable selection (${id})` }); });
  options.filter((option) => `${option.name} ${option.id}`.toLowerCase().includes(search)).forEach((option) => {
    const label = document.createElement("label");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox"; checkbox.checked = scheduleSelectedScope.has(option.id);
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) scheduleSelectedScope.add(option.id); else scheduleSelectedScope.delete(option.id);
      document.getElementById("scheduleScopeCount").textContent = `${scheduleSelectedScope.size} selected`;
      document.getElementById("scheduleScopePreview").textContent = "";
    });
    label.append(checkbox, document.createTextNode(option.name));
    select.appendChild(label);
  });
  if (!select.children.length) select.textContent = search ? "No matching entries." : "No entries available.";
  document.getElementById("scheduleScopeCount").textContent = `${scheduleSelectedScope.size} selected`;
}

async function previewScheduleScope() {
  const project = state.configProjectName;
  const target = document.getElementById("scheduleScopePreview");
  const scopeType = document.getElementById("scheduleScopeType").value;
  const scopeIds = [...scheduleSelectedScope];
  if (!project || !scopeIds.length) { target.textContent = "Select a project and at least one device or group."; return; }
  target.textContent = "Resolving device mappings...";
  try {
    const result = await requestJson(buildAppApiPath("projects", project, "scheduled-report-preview"), { method: "POST", body: { scopeType, scopeIds } });
    if (state.configProjectName !== project) return;
    const label = (id) => {
      const device = state.configDevices.find((item) => String(item.devid) === String(id));
      return device?.name ? `${device.name} (${id})` : `Device ${id}`;
    };
    const lines = [
      `Report rows: ${result.selectedDeviceIds.map(label).join(", ") || "None"}`,
      `Additional supporting LV devices: ${result.supportingDeviceIds.map(label).join(", ") || "None"}`,
      `HT to LV mappings: ${result.transformerPairs.map((pair) => `${label(pair.htDeviceId)} -> ${label(pair.lvDeviceId)}`).join("; ") || "None"}`,
      result.missingGroups.length ? `Missing group IDs: ${result.missingGroups.join(", ")}` : "",
      result.emptyGroups.length ? `Groups without devices: ${result.emptyGroups.map((group) => group.name).join(", ")}` : "",
      "GridVis device availability has not been checked. Schedules remain disabled.",
    ].filter(Boolean);
    target.replaceChildren(...lines.map((line) => { const paragraph = document.createElement("p"); paragraph.textContent = line; return paragraph; }));
  } catch (error) { target.textContent = `Could not resolve scope: ${error.message}`; }
}

async function loadScheduleDrafts() {
  const project = state.configProjectName;
  resetScheduleEditor();
  const status = document.getElementById("scheduleDraftStatus");
  scheduleDrafts = [];
  reportRecipients = [];
  renderRecipientAddressBook();
  scheduleDraftProject = "";
  renderScheduleDrafts();
  if (!project) { status.textContent = "Select a project first."; return; }
  status.textContent = "Loading drafts...";
  try {
    const [drafts, recipients] = await Promise.all([
      requestJson(buildAppApiPath("projects", project, "scheduled-reports")),
      requestJson(buildAppApiPath("projects", project, "report-recipients")),
    ]);
    if (state.configProjectName !== project) return;
    scheduleDrafts = drafts;
    reportRecipients = recipients;
    renderRecipientAddressBook();
    scheduleDraftProject = project;
    status.textContent = "All drafts are disabled; automatic delivery is not available.";
    renderScheduleDrafts();
  } catch (error) { status.textContent = `Could not load drafts: ${error.message}`; }
}

function renderScheduleDrafts() {
  const list = document.getElementById("scheduleDraftList");
  list.replaceChildren();
  if (!scheduleDrafts.length) { list.textContent = "No saved report drafts."; return; }
  scheduleDrafts.forEach((draft) => {
    const row = document.createElement("div");
    row.className = `schedule-library-item${draft.id === scheduleEditingId ? " active" : ""}`;
    const select = document.createElement("button");
    select.type = "button"; select.className = "schedule-library-select";
    select.dataset.editScheduleId = draft.id;
    const name = document.createElement("strong"); name.textContent = draft.name;
    const detail = document.createElement("span"); detail.textContent = `${draft.frequency} at ${draft.time} MYT | ${draft.formats.join(" + ").toUpperCase()} | Disabled`;
    select.append(name, detail); row.appendChild(select);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary-button";
    button.textContent = "Delete draft";
    button.dataset.scheduleId = draft.id;
    row.appendChild(button);
    list.appendChild(row);
  });
}

function resetScheduleEditor() {
  scheduleEditingId = "";
  scheduleSelectedScope = new Set();
  scheduleSelectedRecipients = new Set();
  document.getElementById("scheduleDraftForm").reset();
  document.getElementById("scheduleScopeSearch").value = "";
  document.getElementById("scheduleRecipientSearch").value = "";
  document.getElementById("scheduleEditorTitle").textContent = "New Report Draft";
  document.getElementById("scheduleSaveButton").textContent = "Save Draft";
  document.getElementById("scheduleScopePreview").textContent = "";
  document.getElementById("scheduleTimePreview").textContent = "";
  document.getElementById("scheduleCollectionStatus").textContent = "";
  renderScheduleScopeOptions();
  renderScheduleRecipientOptions();
  renderScheduleDrafts();
}

function handleScheduleLibraryClick(event) {
  const editButton = event.target.closest("[data-edit-schedule-id]");
  if (editButton) {
    const draft = scheduleDrafts.find((item) => item.id === editButton.dataset.editScheduleId);
    if (!draft) return;
    scheduleEditingId = draft.id;
    const get = (id) => document.getElementById(id);
    get("scheduleName").value = draft.name; get("scheduleFrequency").value = draft.frequency;
    get("scheduleTime").value = draft.time; get("scheduleDay").value = draft.day;
    get("scheduleScopeType").value = draft.scopeType;
    scheduleSelectedScope = new Set(draft.scopeIds);
    scheduleSelectedRecipients = new Set(draft.recipients.filter((email) => reportRecipients.includes(email)));
    get("scheduleRecipients").value = draft.recipients.filter((email) => !reportRecipients.includes(email)).join(", ");
    get("scheduleSubject").value = draft.subject; get("scheduleBody").value = draft.body;
    get("schedulePdf").checked = draft.formats.includes("pdf"); get("scheduleExcel").checked = draft.formats.includes("xlsx");
    get("scheduleScopeSearch").value = ""; get("scheduleRecipientSearch").value = "";
    get("scheduleEditorTitle").textContent = `Editing: ${draft.name}`;
    get("scheduleSaveButton").textContent = "Update Draft";
    get("scheduleScopePreview").textContent = "";
    get("scheduleTimePreview").textContent = "";
    get("scheduleCollectionStatus").textContent = "";
    renderScheduleScopeOptions(); renderScheduleRecipientOptions(); renderScheduleDrafts();
    return;
  }
  void deleteScheduleDraft(event);
}

async function saveScheduleDraft(event) {
  event.preventDefault();
  const project = state.configProjectName;
  const status = document.getElementById("scheduleDraftStatus");
  if (!project || project !== scheduleDraftProject) { status.textContent = "Load drafts for the selected project first."; return; }
  const get = (id) => document.getElementById(id);
  const draft = {
    id: scheduleEditingId || Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join(""), name: get("scheduleName").value,
    frequency: get("scheduleFrequency").value, time: get("scheduleTime").value,
    day: Number(get("scheduleDay").value), scopeType: get("scheduleScopeType").value,
    scopeIds: [...scheduleSelectedScope],
    recipients: [...new Set([...scheduleSelectedRecipients, ...get("scheduleRecipients").value.split(",").map((value) => value.trim()).filter(Boolean)])],
    subject: get("scheduleSubject").value, body: get("scheduleBody").value,
    formats: [get("schedulePdf").checked && "pdf", get("scheduleExcel").checked && "xlsx"].filter(Boolean),
  };
  try {
    const next = scheduleEditingId ? scheduleDrafts.map((item) => item.id === scheduleEditingId ? draft : item) : [...scheduleDrafts, draft];
    if (scheduleEditingId && !scheduleDrafts.some((item) => item.id === scheduleEditingId)) throw new Error("This draft no longer exists. Reload before saving.");
    const drafts = await requestJson(buildAppApiPath("projects", project, "scheduled-reports"), { method: "PUT", body: { schedules: next } });
    if (state.configProjectName !== project) return;
    scheduleDrafts = drafts;
    scheduleEditingId = draft.id;
    get("scheduleEditorTitle").textContent = `Editing: ${draft.name}`;
    get("scheduleSaveButton").textContent = "Update Draft";
    status.textContent = "Draft saved. Automatic delivery is not available.";
    renderScheduleDrafts();
  } catch (error) { status.textContent = `Could not save draft: ${error.message}`; }
}

async function deleteScheduleDraft(event) {
  const id = event.target?.dataset?.scheduleId;
  const project = state.configProjectName;
  if (!id || !project || project !== scheduleDraftProject || !window.confirm("Delete this schedule draft?")) return;
  const status = document.getElementById("scheduleDraftStatus");
  try {
    const drafts = await requestJson(buildAppApiPath("projects", project, "scheduled-reports"), { method: "PUT", body: { schedules: scheduleDrafts.filter((draft) => draft.id !== id) } });
    if (state.configProjectName !== project) return;
    scheduleDrafts = drafts;
    if (scheduleEditingId === id) resetScheduleEditor();
    status.textContent = "Draft deleted.";
    renderScheduleDrafts();
  } catch (error) { status.textContent = `Could not delete draft: ${error.message}`; }
}

function setActiveConfigModule(moduleId) {
  if (!getConfigModuleEntries().some((entry) => entry.id === moduleId)) {
    return;
  }
  state.activeConfigModule = moduleId;
  renderConfigModuleTabs();
}

function renderConfigModuleTabs() {
  getConfigModuleEntries().forEach((entry) => {
    const active = entry.id === state.activeConfigModule;
    entry.tab.classList.toggle("active", active);
    entry.tab.setAttribute("aria-selected", String(active));
    entry.tab.tabIndex = active ? 0 : -1;
    entry.panel.classList.toggle("hidden", !active);
    entry.panel.setAttribute("aria-hidden", String(!active));
  });
}

function renderConfigPage() {
  const projectLabel = state.configProjectName
    ? getProjectDisplayName(state.configProjectName)
    : "No project selected";
  configProjectSummary.textContent = state.configDevices.length
    ? `${projectLabel} | ${state.configDevices.length} device(s)`
    : "Select a project to configure device mappings.";
  renderConfigModuleTabs();
  updateMonthlyThresholdHint();
  renderSubstationControls();
  renderConfigFilteredControls();
  updateConfigMetricCurrentThresholds();
  renderTransformerMappingList();
  renderReportLinkControls();
  renderBillingConfiguration();
}

function normalizeBillingConfiguration(value = {}) {
  const source = value && typeof value === "object" && !Array.isArray(value) ? value : {};
  return {
    tariffName: String(source.tariffName || "Custom tariff").trim() || "Custom tariff",
    currency: String(source.currency || "MYR").trim().toUpperCase() || "MYR",
    useTou: source.useTou === true,
    flatEnergyRate: nonNegativeConfigNumber(source.flatEnergyRate ?? source.energyRate),
    peakEnergyRate: nonNegativeConfigNumber(source.peakEnergyRate),
    offPeakEnergyRate: nonNegativeConfigNumber(source.offPeakEnergyRate),
    exportRate: nonNegativeConfigNumber(source.exportRate),
    demandRate: nonNegativeConfigNumber(source.demandRate),
    fixedCharge: nonNegativeConfigNumber(source.fixedCharge),
    minimumCharge: nonNegativeConfigNumber(source.minimumCharge),
    taxPercent: nonNegativeConfigNumber(source.taxPercent),
    afaRateSen: finiteConfigNumber(source.afaRateSen),
    peakStartTime: normalizeBillingTime(source.peakStartTime, "08:00"),
    peakEndTime: normalizeBillingTime(source.peakEndTime, "22:00"),
    peakDays: normalizeBillingPeakDays(source.peakDays),
  };
}

function normalizeBillingTime(value, fallback) {
  return /^([01]\d|2[0-3]):[0-5]\d$/.test(String(value || "")) ? String(value) : fallback;
}

function normalizeBillingPeakDays(value) {
  const days = Array.isArray(value)
    ? [...new Set(value.map(Number).filter((day) => Number.isInteger(day) && day >= 0 && day <= 6))]
    : [1, 2, 3, 4, 5];
  return days.sort((left, right) => left - right);
}

function finiteConfigNumber(value) {
  if (value === null || value === undefined || String(value).trim() === "") return 0;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

function nonNegativeConfigNumber(value) {
  return Math.max(0, finiteConfigNumber(value));
}

function getProjectBillingConfiguration(projectName) {
  const safeProjectName = String(projectName || "").trim();
  return normalizeBillingConfiguration(state.billingConfigurationsByProject[safeProjectName]);
}

function renderBillingConfiguration() {
  const config = getProjectBillingConfiguration(state.configProjectName);
  billingConfigTariffNameInput.value = config.tariffName;
  billingConfigCurrencySelect.value = config.currency;
  billingConfigUseTouSelect.value = String(config.useTou);
  billingConfigEnergyRateInput.value = config.flatEnergyRate;
  billingConfigPeakRateInput.value = config.peakEnergyRate;
  billingConfigOffPeakRateInput.value = config.offPeakEnergyRate;
  billingConfigExportRateInput.value = config.exportRate;
  billingConfigDemandRateInput.value = config.demandRate;
  billingConfigFixedChargeInput.value = config.fixedCharge;
  billingConfigMinimumChargeInput.value = config.minimumCharge;
  billingConfigTaxInput.value = config.taxPercent;
  billingConfigAfaRateInput.value = config.afaRateSen;
  billingConfigPeakStartInput.value = config.peakStartTime;
  billingConfigPeakEndInput.value = config.peakEndTime;
  billingConfigPeakDays.querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
    checkbox.checked = config.peakDays.includes(Number(checkbox.value));
  });
  saveBillingConfigurationButton.disabled = !state.configProjectName;
  billingConfigHint.textContent = !state.configProjectName
    ? "Select a project in Device Management before saving billing configuration."
    : "Saved rates are applied to GridVis readings when a report is generated.";
}

async function saveBillingConfiguration() {
  if (!state.configProjectName) {
    setStatus("Select a project before saving billing configuration.", true);
    return;
  }
  const configuration = normalizeBillingConfiguration({
    tariffName: billingConfigTariffNameInput.value,
    currency: billingConfigCurrencySelect.value,
    useTou: billingConfigUseTouSelect.value === "true",
    flatEnergyRate: billingConfigEnergyRateInput.value,
    peakEnergyRate: billingConfigPeakRateInput.value,
    offPeakEnergyRate: billingConfigOffPeakRateInput.value,
    exportRate: billingConfigExportRateInput.value,
    demandRate: billingConfigDemandRateInput.value,
    fixedCharge: billingConfigFixedChargeInput.value,
    minimumCharge: billingConfigMinimumChargeInput.value,
    taxPercent: billingConfigTaxInput.value,
    afaRateSen: billingConfigAfaRateInput.value,
    peakStartTime: billingConfigPeakStartInput.value,
    peakEndTime: billingConfigPeakEndInput.value,
    peakDays: [...billingConfigPeakDays.querySelectorAll('input[type="checkbox"]:checked')]
      .map((checkbox) => Number(checkbox.value)),
  });
  saveBillingConfigurationButton.disabled = true;
  try {
    const payload = await requestJson(
      buildAppApiPath("projects", state.configProjectName, "billing-configuration"),
      { method: "PUT", body: { configuration } }
    );
    applyProjectConfigurationPayload(state.configProjectName, payload);
    renderBillingConfiguration();
    setStatus(`Saved billing configuration for ${getProjectDisplayName(state.configProjectName)}.`);
  } catch (error) {
    setStatus(`Failed to save billing configuration. ${error.message}`, true);
  } finally {
    saveBillingConfigurationButton.disabled = !state.configProjectName;
  }
}

function normalizeSubstationName(value) {
  return String(value || "").trim();
}

function normalizeElectricalSide(value) {
  const side = String(value || "").trim().toUpperCase();
  return ELECTRICAL_SIDES.includes(side) ? side : "";
}

function getProjectSubstationConfig(projectName) {
  const safeProjectName = String(projectName || "").trim();
  if (!safeProjectName) {
    return {
      substations: [],
      deviceAssignments: {},
      deviceLabels: {},
      mainIntakes: [],
      mainIntakeAssignments: {},
    };
  }

  const config = state.substationMappingsByProject?.[safeProjectName];
  if (!config || typeof config !== "object") {
    return {
      substations: [],
      deviceAssignments: {},
      deviceLabels: {},
      mainIntakes: [],
      mainIntakeAssignments: {},
    };
  }

  return {
    substations: Array.isArray(config.substations)
      ? [...config.substations].sort(
          (left, right) =>
            compareTextValues(left?.name, right?.name) || compareTextValues(left?.id, right?.id)
        )
      : [],
    deviceAssignments:
      config.deviceAssignments && typeof config.deviceAssignments === "object"
        ? { ...config.deviceAssignments }
        : {},
    deviceLabels:
      config.deviceLabels && typeof config.deviceLabels === "object"
        ? { ...config.deviceLabels }
        : {},
    mainIntakes: Array.isArray(config.mainIntakes)
      ? [...config.mainIntakes].sort(
          (left, right) =>
            compareTextValues(left?.name, right?.name) || compareTextValues(left?.id, right?.id)
        )
      : [],
    mainIntakeAssignments:
      config.mainIntakeAssignments && typeof config.mainIntakeAssignments === "object"
        ? { ...config.mainIntakeAssignments }
        : {},
  };
}

function setProjectSubstationConfig(projectName, nextConfig) {
  const safeProjectName = String(projectName || "").trim();
  if (!safeProjectName) {
    return;
  }

  state.substationMappingsByProject[safeProjectName] = {
    substations: Array.isArray(nextConfig?.substations) ? [...nextConfig.substations] : [],
    deviceAssignments:
      nextConfig?.deviceAssignments && typeof nextConfig.deviceAssignments === "object"
        ? { ...nextConfig.deviceAssignments }
        : {},
    deviceLabels:
      nextConfig?.deviceLabels && typeof nextConfig.deviceLabels === "object"
        ? { ...nextConfig.deviceLabels }
        : {},
    mainIntakes: Array.isArray(nextConfig?.mainIntakes) ? [...nextConfig.mainIntakes] : [],
    mainIntakeAssignments:
      nextConfig?.mainIntakeAssignments && typeof nextConfig.mainIntakeAssignments === "object"
        ? { ...nextConfig.mainIntakeAssignments }
        : {},
  };
}

function normalizeSubstationApiConfig(projectName, payload) {
  const safeProjectName = String(projectName || "").trim();
  const substations = (Array.isArray(payload?.substations) ? payload.substations : [])
    .map((substation) => {
      const id = String(substation?.id || "").trim();
      const name = normalizeSubstationName(substation?.name);
      if (!id || !name) {
        return null;
      }
      return {
        id,
        name,
        projectName: safeProjectName,
      };
    })
    .filter(Boolean)
    .sort((left, right) => compareTextValues(left?.name, right?.name) || compareTextValues(left?.id, right?.id));

  const substationLookup = new Map(substations.map((substation) => [substation.id, substation]));
  const deviceAssignments = {};
  (Array.isArray(payload?.deviceAssignments) ? payload.deviceAssignments : []).forEach((assignment) => {
    const deviceId = String(assignment?.deviceId || "").trim();
    const substationId = String(assignment?.substationId || "").trim();
    const substation = substationLookup.get(substationId);
    if (!deviceId || !substationId || !substation) {
      return;
    }
    deviceAssignments[deviceId] = {
      substationId,
      substationName: substation.name,
      side: normalizeElectricalSide(assignment?.side),
    };
  });

  const deviceLabels = {};
  (Array.isArray(payload?.deviceLabels) ? payload.deviceLabels : []).forEach((entry) => {
    const deviceId = String(entry?.deviceId || "").trim();
    const label = String(entry?.label || "").trim();
    if (!deviceId || !label) {
      return;
    }
    deviceLabels[deviceId] = label;
  });

  const mainIntakes = (Array.isArray(payload?.mainIntakes) ? payload.mainIntakes : [])
    .map((item) => {
      const id = String(item?.id || "").trim();
      const name = String(item?.name || "").trim();
      if (!id || !name) {
        return null;
      }
      return {
        id,
        name,
        projectName: safeProjectName,
      };
    })
    .filter(Boolean)
    .sort(
      (left, right) =>
        compareTextValues(left?.name, right?.name) || compareTextValues(left?.id, right?.id)
    );

  const mainIntakeLookup = new Map(mainIntakes.map((item) => [item.id, item]));
  const mainIntakeAssignments = {};
  (Array.isArray(payload?.mainIntakeAssignments) ? payload.mainIntakeAssignments : []).forEach((entry) => {
    const deviceId = String(entry?.deviceId || "").trim();
    const mainIntakeId = String(entry?.mainIntakeId || "").trim();
    const mainIntake = mainIntakeLookup.get(mainIntakeId);
    if (!deviceId || !mainIntakeId || !mainIntake) {
      return;
    }
    mainIntakeAssignments[deviceId] = {
      mainIntakeId,
      mainIntakeName: mainIntake.name,
      side: normalizeElectricalSide(entry?.side),
    };
  });

  const thresholdOverridesByDevice = {};
  const rawThresholds = payload?.thresholdOverridesByDevice;
  if (rawThresholds && typeof rawThresholds === "object" && !Array.isArray(rawThresholds)) {
    Object.entries(rawThresholds).forEach(([deviceId, thresholds]) => {
      const safeDeviceId = String(deviceId || "").trim();
      if (safeDeviceId && thresholds && typeof thresholds === "object") {
        thresholdOverridesByDevice[safeDeviceId] = thresholds;
      }
    });
  }

  const transformerMappings = (Array.isArray(payload?.transformerMappings)
    ? payload.transformerMappings
    : [])
    .map((mapping) => {
      const htDeviceId = String(mapping?.htDeviceId || "").trim();
      const lvDeviceId = String(mapping?.lvDeviceId || "").trim();
      if (!htDeviceId || !lvDeviceId || htDeviceId === lvDeviceId) {
        return null;
      }
      return {
        projectName: safeProjectName,
        htDeviceId,
        lvDeviceId,
        label: String(mapping?.label || "").trim(),
        ratedKva: mapping?.ratedKva ?? null,
      };
    })
    .filter(Boolean);
  const billingConfiguration = normalizeBillingConfiguration(payload?.billingConfiguration);

  return {
    substations,
    deviceAssignments,
    deviceLabels,
    mainIntakes,
    mainIntakeAssignments,
    thresholdOverridesByDevice,
    transformerMappings,
    billingConfiguration,
  };
}

function applyProjectConfigurationPayload(projectName, payload) {
  const safeProjectName = String(projectName || "").trim();
  const config = normalizeSubstationApiConfig(safeProjectName, payload);
  customReportGroupsByProject[safeProjectName] = Array.isArray(payload?.customReportGroups) ? payload.customReportGroups : [];
  setProjectSubstationConfig(safeProjectName, config);
  state.thresholdOverridesByProject[safeProjectName] = config.thresholdOverridesByDevice;
  state.transformerMappingsByProject[safeProjectName] = config.transformerMappings;
  state.transformerSensorMappingsByProject[safeProjectName] = Array.isArray(payload?.transformerSensorMappings) ? payload.transformerSensorMappings : [];
  state.billingConfigurationsByProject[safeProjectName] = config.billingConfiguration;
  return config;
}

async function fetchProjectSubstationConfig(projectName, { force = false } = {}) {
  const safeProjectName = String(projectName || "").trim();
  if (!safeProjectName) {
    return {
      substations: [],
      deviceAssignments: {},
      deviceLabels: {},
      mainIntakes: [],
      mainIntakeAssignments: {},
      thresholdOverridesByDevice: {},
      transformerMappings: [],
      billingConfiguration: normalizeBillingConfiguration(),
    };
  }

  if (!force && state.substationMappingsByProject?.[safeProjectName]) {
    return getProjectSubstationConfig(safeProjectName);
  }

  const payload = await requestJson(buildAppApiPath("projects", safeProjectName, "substations"));
  return applyProjectConfigurationPayload(safeProjectName, payload);
}

function getProjectSubstations(projectName) {
  return getProjectSubstationConfig(projectName).substations;
}

function getProjectDeviceAssignments(projectName) {
  return getProjectSubstationConfig(projectName).deviceAssignments;
}

function getProjectDeviceLabels(projectName) {
  return getProjectSubstationConfig(projectName).deviceLabels;
}

function getProjectMainIntakes(projectName) {
  return getProjectSubstationConfig(projectName).mainIntakes;
}

function getProjectMainIntakeAssignments(projectName) {
  return getProjectSubstationConfig(projectName).mainIntakeAssignments;
}

function getProjectSubstationById(projectName, substationId) {
  const safeSubstationId = String(substationId || "").trim();
  return getProjectSubstations(projectName).find(
    (substation) => String(substation?.id || "") === safeSubstationId
  ) || null;
}

function getProjectAssignedSubstationId(projectName, deviceId) {
  const assignments = getProjectDeviceAssignments(projectName);
  return String(assignments[String(deviceId || "").trim()]?.substationId || "");
}

function getProjectAssignedSubstation(projectName, deviceId) {
  const assignments = getProjectDeviceAssignments(projectName);
  return normalizeSubstationName(assignments[String(deviceId || "").trim()]?.substationName) || "Unassigned";
}

function getProjectAssignedSubstationSide(projectName, deviceId) {
  const assignments = getProjectDeviceAssignments(projectName);
  return normalizeElectricalSide(assignments[String(deviceId || "").trim()]?.side);
}

function getProjectDeviceLabel(projectName, deviceId) {
  const labels = getProjectDeviceLabels(projectName);
  return String(labels[String(deviceId || "").trim()] || "").trim();
}

function getProjectMainIntakeById(projectName, mainIntakeId) {
  const safeMainIntakeId = String(mainIntakeId || "").trim();
  return getProjectMainIntakes(projectName).find(
    (mainIntake) => String(mainIntake?.id || "") === safeMainIntakeId
  ) || null;
}

function getProjectAssignedMainIntakeId(projectName, deviceId) {
  const assignments = getProjectMainIntakeAssignments(projectName);
  return String(assignments[String(deviceId || "").trim()]?.mainIntakeId || "");
}

function getProjectAssignedMainIntake(projectName, deviceId) {
  const assignments = getProjectMainIntakeAssignments(projectName);
  return String(assignments[String(deviceId || "").trim()]?.mainIntakeName || "").trim() || "Unassigned";
}

function getProjectAssignedMainIntakeSide(projectName, deviceId) {
  const assignments = getProjectMainIntakeAssignments(projectName);
  return normalizeElectricalSide(assignments[String(deviceId || "").trim()]?.side);
}

function getDeviceReportCategory(deviceId, projectName = state.projectName) {
  const mainIntakeName = getProjectAssignedMainIntake(projectName, deviceId);
  if (mainIntakeName && mainIntakeName !== "Unassigned") {
    return mainIntakeName;
  }
  const substationName = getProjectAssignedSubstation(projectName, deviceId);
  return String(substationName || "").trim() || "Unassigned";
}

function isDeviceAssignedToMainIntake(deviceId, projectName = state.projectName) {
  const mainIntakeName = getProjectAssignedMainIntake(projectName, deviceId);
  return Boolean(mainIntakeName && mainIntakeName !== "Unassigned");
}

function buildMainIntakeReportRows(projectName) {
  const includeDate = shouldIncludeDateColumn();
  const selectedIds = new Set(state.latestDeviceTables.map((table) => String(table.deviceId)));
  return groupDeviceTablesByDate([...state.latestDeviceTables, ...state.latestSupportingDeviceTables]).flatMap(({ date, deviceTables }) =>
    buildMainIntakeRowsForDate(projectName, deviceTables, selectedIds).map((row) =>
      includeDate ? { ...row, Date: date } : row
    )
  ).sort((left, right) =>
    compareTextValues(left?.["Main Intake"], right?.["Main Intake"]) ||
    compareTextValues(left?.Device, right?.Device) ||
    compareTextValues(left?.Date, right?.Date)
  );
}

function buildMainIntakeRowsForDate(projectName, deviceTables, selectedIds = null) {
  const safeProjectName = String(projectName || "").trim();
  if (!safeProjectName) {
    return [];
  }

  const assignments = getProjectMainIntakeAssignments(safeProjectName);
  const groupedRowsByDevice = new Map(
    (Array.isArray(deviceTables) ? deviceTables : []).map((deviceTable) => [
      String(deviceTable?.deviceId || ""),
      Array.isArray(deviceTable?.rows) ? deviceTable.rows : [],
    ])
  );
  const latestMetricRowsByDevice = new Map(
    (Array.isArray(deviceTables) ? deviceTables : []).map((deviceTable) => {
      const safeRows = Array.isArray(deviceTable?.rows) ? deviceTable.rows : [];
      const latestRow = safeRows.length ? safeRows[safeRows.length - 1] : null;
      const transformationRatioMetrics = latestRow
        ? buildTransformationRatioMetrics(
            deviceTable.deviceId,
            latestRow,
            state.latestDatasetColumns,
            groupedRowsByDevice
          )
        : {};
      const derivedNominalMetrics = latestRow ? buildDerivedNominalMetrics(latestRow) : {};
      return [
        String(deviceTable?.deviceId || ""),
        latestRow
          ? {
              ...latestRow,
              ...derivedNominalMetrics,
              ...transformationRatioMetrics,
            }
          : null,
      ];
    })
  );
  const rows = [];

  Object.entries(assignments).forEach(([deviceId, assignment]) => {
    if (selectedIds && !selectedIds.has(String(deviceId))) return;
    const mainIntakeName = String(assignment?.mainIntakeName || "").trim();
    if (!mainIntakeName) {
      return;
    }

    const latestMetrics = latestMetricRowsByDevice.get(String(deviceId)) || null;
    if (!latestMetrics) {
      return;
    }

    const voltageContext = resolveVoltageMetricContext(
      deviceId,
      (lookupDeviceId) => latestMetricRowsByDevice.get(String(lookupDeviceId || "").trim()) || null,
      safeProjectName,
      {
        lvFallbackClasses: [MAIN_INTAKE_VOLTAGE_CONTEXT.lvClass],
        hvFallbackClasses: [MAIN_INTAKE_VOLTAGE_CONTEXT.hvClass],
        expectedVoltageClasses: {
          lv: MAIN_INTAKE_VOLTAGE_CONTEXT.lvClass,
          hv: MAIN_INTAKE_VOLTAGE_CONTEXT.hvClass,
        },
        currentSide: assignment.side,
      }
    );

    const mainIntakeCompliance = {
      "LV Voltage": evaluateVoltageContextCompliance(voltageContext.lv, "LV Voltage"),
      "HV Voltage": evaluateVoltageContextCompliance(voltageContext.hv, "HV Voltage"),
      Load: evaluateSingleMetricCompliance(latestMetrics, "LOAD_PERCENT", "Load", { deviceId }),
      "LV Power Factor": evaluateSingleMetricCompliance(
        latestMetrics,
        "POWER_FACTOR",
        "LV Power Factor",
        { deviceId }
      ),
      "LV Voltage Unbalance": evaluateSingleMetricCompliance(
        latestMetrics,
        "V_UNBALANCE",
        "LV Voltage Unbalance",
        { deviceId }
      ),
      "LV Current Unbalance": evaluateSingleMetricCompliance(
        latestMetrics,
        "A_UNBALANCE",
        "LV Current Unbalance",
        { deviceId }
      ),
      "TX Temperature": evaluateTransformerSensor(latestMetrics, "TX_TEMPERATURE"),
      "TX Pressure": evaluateTransformerSensor(latestMetrics, "TX_PRESSURE"),
    };

    rows.push({
      _analytics: buildAnalyticsRecordMetadata(
        deviceId,
        getDeviceDisplayName(deviceId),
        "main-intake",
        mainIntakeName,
        mainIntakeCompliance
      ),
      "Main Intake": mainIntakeName,
      Device: getDeviceDisplayName(deviceId),
      "LV Voltage": formatVoltageChannelDisplay(voltageContext.lv, getMetricCellDisplayValue(
        mainIntakeCompliance["LV Voltage"],
        formatMainIntakeMetricNumber(voltageContext.lv?.value, 2),
        { showFailureDetails: true, voltageBreachesOnly: true }
      )),
      "HV Voltage": formatVoltageChannelDisplay(voltageContext.hv, getMetricCellDisplayValue(
        mainIntakeCompliance["HV Voltage"],
        formatMainIntakeMetricNumber(voltageContext.hv?.value, 2),
        { showFailureDetails: true, voltageBreachesOnly: true }
      )),
      Load: formatMainIntakeMetricPercent(latestMetrics?.LOAD_PERCENT),
      "LV Power Factor": formatMainIntakeMetricNumber(latestMetrics?.POWER_FACTOR, 2),
      "LV Voltage Unbalance": formatMainIntakeMetricPercent(latestMetrics?.V_UNBALANCE),
      "LV Current Unbalance": formatMainIntakeMetricPercent(latestMetrics?.A_UNBALANCE),
      "TX Temperature": formatMappedReportMetric(
        latestMetrics,
        "TX_TEMPERATURE",
        "TxTemperatureUnit",
        "degC"
      ),
      "TX Pressure": formatMappedReportMetric(
        latestMetrics,
        "TX_PRESSURE",
        "TxPressureUnit",
        ""
      ),
    });
  });

  rows.sort(
    (left, right) =>
      compareTextValues(left?.["Main Intake"], right?.["Main Intake"]) ||
      compareTextValues(left?.Device, right?.Device)
  );
  return rows;
}

function applyProjectSubstationMappings(devices, projectName) {
  const mappedDevices = cloneDeviceList(devices).map((device) => ({
    ...device,
    site: getProjectAssignedSubstation(projectName, device?.devid),
    customLabel: getProjectDeviceLabel(projectName, device?.devid),
  }));
  mappedDevices.sort(
    (left, right) =>
      compareTextValues(getDeviceSite(left), getDeviceSite(right)) ||
      compareTextValues(left?.name, right?.name) ||
      compareTextValues(left?.devid, right?.devid)
  );
  return mappedDevices;
}

function syncLoadedDevicesForProject(projectName) {
  const safeProjectName = String(projectName || "").trim();
  if (!safeProjectName) {
    return;
  }

  if (state.projectName === safeProjectName) {
    state.devices = applyProjectSubstationMappings(state.devices, safeProjectName);
    pruneSelectedReportDevicesToFilter();
    renderDeviceOptions();
    if (state.latestDeviceTables.length) {
      const nextDeviceTables = state.latestDeviceTables.map((deviceTable) => ({
        ...deviceTable,
        substation: getProjectAssignedSubstation(safeProjectName, deviceTable.deviceId),
      }));
      renderDeviceTables(nextDeviceTables, state.latestDatasetColumns, state.latestDatasetColumnGroups);
    }
    renderMainIntakeReportTable();
  }

  if (state.configProjectName === safeProjectName) {
    state.configDevices = applyProjectSubstationMappings(state.configDevices, safeProjectName);
  }
}

async function saveDeviceLabelForProject(projectName, deviceId, label) {
  const safeProjectName = String(projectName || "").trim();
  const safeDeviceId = String(deviceId || "").trim();
  if (!safeProjectName || !safeDeviceId) {
    throw new Error("Project and device are required.");
  }

  const payload = await requestJson(buildAppApiPath("projects", safeProjectName, "device-labels"), {
    method: "PUT",
    body: {
      deviceId: safeDeviceId,
      label: String(label || "").trim(),
    },
  });
  setProjectSubstationConfig(
    safeProjectName,
    normalizeSubstationApiConfig(safeProjectName, payload)
  );
  syncLoadedDevicesForProject(safeProjectName);
  return getProjectDeviceLabel(safeProjectName, safeDeviceId);
}

async function addMainIntakeForConfigProject() {
  if (!state.configProjectName) {
    setStatus("Select a project on the Configuration page before adding a main intake.", true);
    return;
  }

  const mainIntakeName = String(mainIntakeNameInput?.value || "").trim();
  if (!mainIntakeName) {
    setStatus("Enter a main intake name before adding it.", true);
    return;
  }

  const config = getProjectSubstationConfig(state.configProjectName);
  if (config.mainIntakes.some((mainIntake) => mainIntake?.name === mainIntakeName)) {
    setStatus(`Main intake "${mainIntakeName}" already exists for this project.`, true);
    return;
  }

  try {
    const payload = await requestJson(buildAppApiPath("projects", state.configProjectName, "main-intakes"), {
      method: "POST",
      body: { name: mainIntakeName },
    });
    setProjectSubstationConfig(
      state.configProjectName,
      normalizeSubstationApiConfig(state.configProjectName, payload)
    );
    syncLoadedDevicesForProject(state.configProjectName);
    mainIntakeNameInput.value = "";
    renderConfigPage();
    setStatus(`Main intake "${mainIntakeName}" added.`);
  } catch (error) {
    setStatus(`Failed to add main intake. ${error.message}`, true);
  }
}

async function saveMainIntakeMappingForProject(projectName, deviceIds, mainIntakeId, side = "") {
  const safeProjectName = String(projectName || "").trim();
  const safeDeviceIds = (Array.isArray(deviceIds) ? deviceIds : [])
    .map((deviceId) => String(deviceId || "").trim())
    .filter(Boolean);
  if (!safeProjectName || !safeDeviceIds.length) {
    throw new Error("Project and device are required.");
  }

  const payload = await requestJson(buildAppApiPath("projects", safeProjectName, "main-intakes"), {
    method: "PUT",
    body: {
      deviceIds: safeDeviceIds,
      mainIntakeId: String(mainIntakeId || "").trim() || null,
      side: normalizeElectricalSide(side) || null,
    },
  });
  setProjectSubstationConfig(
    safeProjectName,
    normalizeSubstationApiConfig(safeProjectName, payload)
  );
  syncLoadedDevicesForProject(safeProjectName);
  return safeDeviceIds.length;
}

function getPreferredDeviceLabel(deviceOrId, options = {}) {
  const projectName = String(options?.projectName || state.projectName || state.configProjectName || "").trim();
  if (deviceOrId && typeof deviceOrId === "object") {
    return String(deviceOrId?.customLabel || "").trim() || String(deviceOrId?.name || deviceOrId?.devid || "").trim();
  }

  const device = getDeviceRecordById(deviceOrId);
  const configuredLabel =
    String(device?.customLabel || "").trim() || getProjectDeviceLabel(projectName, deviceOrId);
  if (configuredLabel) {
    return configuredLabel;
  }
  return String(device?.name || deviceOrId || "").trim();
}

function buildSubstationOptionMarkup(projectName, selectedSubstation = "") {
  const safeSelectedSubstation = String(selectedSubstation || "").trim();
  const options = ['<option value="">Unassigned</option>'];
  getProjectSubstations(projectName).forEach((substation) => {
    const isSelected = String(substation?.id || "") === safeSelectedSubstation ? ' selected' : "";
    options.push(
      `<option value="${escapeHtml(substation?.id || "")}"${isSelected}>${escapeHtml(substation?.name || "")}</option>`
    );
  });
  return options.join("");
}

function buildMainIntakeOptionMarkup(projectName, selectedMainIntakeId = "") {
  const safeSelectedMainIntakeId = String(selectedMainIntakeId || "").trim();
  const options = ['<option value="">Unassigned</option>'];
  getProjectMainIntakes(projectName).forEach((mainIntake) => {
    const mainIntakeId = String(mainIntake?.id || "").trim();
    if (!mainIntakeId) {
      return;
    }
    const isSelected = mainIntakeId === safeSelectedMainIntakeId ? ' selected' : "";
    options.push(
      `<option value="${escapeHtml(mainIntakeId)}"${isSelected}>${escapeHtml(mainIntake?.name || "")}</option>`
    );
  });
  return options.join("");
}

function buildElectricalSideOptionMarkup(selectedSide = "") {
  const safeSelectedSide = normalizeElectricalSide(selectedSide);
  return [
    '<option value="">Unspecified</option>',
    ...ELECTRICAL_SIDES.map(
      (side) => `<option value="${side}"${side === safeSelectedSide ? " selected" : ""}>${side}</option>`
    ),
  ].join("");
}

function summarizeAssignmentSides(assignments, assignmentKey, groupId) {
  const matchingAssignments = Object.values(assignments).filter(
    (assignment) => String(assignment?.[assignmentKey] || "") === String(groupId || "")
  );
  const counts = matchingAssignments.reduce(
    (result, assignment) => {
      const side = normalizeElectricalSide(assignment?.side);
      result[side || "unspecified"] += 1;
      return result;
    },
    { HT: 0, LV: 0, unspecified: 0 }
  );
  const sideSummary = [
    counts.HT ? `${counts.HT} HT` : "",
    counts.LV ? `${counts.LV} LV` : "",
    counts.unspecified ? `${counts.unspecified} unspecified` : "",
  ].filter(Boolean);
  return `${matchingAssignments.length} device(s) mapped${sideSummary.length ? ` (${sideSummary.join(", ")})` : ""}`;
}

function renderSubstationControls() {
  const substations = getProjectSubstations(state.configProjectName);
  const mainIntakes = getProjectMainIntakes(state.configProjectName);
  substationCount.textContent = `${substations.length} substation(s)`;
  substationAssignmentSelect.innerHTML = `<option value="">Select substation</option>${substations
    .map(
      (substation) =>
        `<option value="${escapeHtml(substation?.id || "")}">${escapeHtml(substation?.name || "")}</option>`
    )
    .join("")}`;
  if (mainIntakeCount) {
    mainIntakeCount.textContent = `${mainIntakes.length} main intake(s)`;
  }
  if (mainIntakeAssignmentSelect) {
    mainIntakeAssignmentSelect.innerHTML = `<option value="">Select main intake</option>${mainIntakes
      .map(
        (mainIntake) =>
          `<option value="${escapeHtml(mainIntake?.id || "")}">${escapeHtml(mainIntake?.name || "")}</option>`
      )
      .join("")}`;
  }

  substationList.innerHTML = "";
  if (mainIntakeList) {
    mainIntakeList.innerHTML = "";
  }
  if (!state.configProjectName) {
    substationList.innerHTML = '<div class="config-empty">Select a project before managing substations.</div>';
    if (mainIntakeList) {
      mainIntakeList.innerHTML =
        '<div class="config-empty">Select a project before managing main intake mappings.</div>';
    }
    return;
  }

  if (!substations.length) {
    substationList.innerHTML = '<div class="config-empty">No substations configured for this project.</div>';
  }

  if (mainIntakeList && !mainIntakes.length) {
    mainIntakeList.innerHTML = '<div class="config-empty">No main intakes configured for this project.</div>';
  }

  if (substations.length) {
    const assignments = getProjectDeviceAssignments(state.configProjectName);
    substations.forEach((substation) => {
      const row = document.createElement("div");
      row.className = "substation-list-row";

      const text = document.createElement("div");
      text.innerHTML = `
        <div class="config-device-name">${escapeHtml(substation?.name || "")}</div>
        <div class="config-device-subtext">${escapeHtml(
          summarizeAssignmentSides(assignments, "substationId", substation?.id)
        )}</div>
      `;

      const removeButton = document.createElement("button");
      removeButton.type = "button";
      removeButton.className = "secondary-button";
      removeButton.textContent = "Remove";
      removeButton.addEventListener("click", async () => {
        await removeSubstationDefinition(state.configProjectName, substation?.id);
      });

      row.appendChild(text);
      row.appendChild(removeButton);
      substationList.appendChild(row);
    });
  }

  if (!mainIntakeList) {
    return;
  }

  const mainIntakeAssignments = getProjectMainIntakeAssignments(state.configProjectName);
  mainIntakes.forEach((mainIntake) => {
    const row = document.createElement("div");
    row.className = "main-intake-row";

    const text = document.createElement("div");
    text.innerHTML = `
      <div class="config-device-name">${escapeHtml(mainIntake?.name || "")}</div>
      <div class="config-device-subtext">${escapeHtml(
        summarizeAssignmentSides(mainIntakeAssignments, "mainIntakeId", mainIntake?.id)
      )}</div>
    `;

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "secondary-button";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", async () => {
      await removeMainIntakeDefinition(state.configProjectName, mainIntake?.id);
    });

    row.appendChild(text);
    row.appendChild(removeButton);
    mainIntakeList.appendChild(row);
  });
}

function slugifyReportLinkPart(value) {
  return String(value || "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64)
    .replace(/-+$/g, "");
}

function getReportLinkGroups(groupType = reportLinkGroupTypeSelect.value) {
  if (groupType === "custom") return customReportGroupsByProject[state.configProjectName] || [];
  return groupType === "main-intake"
    ? getProjectMainIntakes(state.configProjectName)
    : getProjectSubstations(state.configProjectName);
}

function updateReportLinkSideControl() {
  const custom = reportLinkGroupTypeSelect.value === "custom";
  reportLinkSideSelect.disabled = custom;
  reportLinkSideSelect.value = custom ? "ALL" : (reportLinkSideSelect.value === "LV" ? "LV" : "HT");
}

function renderCustomReportGroupDevices() {
  const container = document.getElementById("customReportGroupDevices");
  const query = document.getElementById("customReportGroupSearch").value.trim().toLowerCase();
  container.replaceChildren();
  for (const device of state.configDevices || []) {
    const id = String(device.devid);
    const label = `${getPreferredDeviceLabel(device, { projectName: state.configProjectName })} (${id})`;
    if (!label.toLowerCase().includes(query)) continue;
    const entry = document.createElement("label");
    entry.className = "config-device-item";
    const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.value = id; checkbox.checked = customReportGroupSelection.has(id);
    checkbox.addEventListener("change", () => checkbox.checked ? customReportGroupSelection.add(id) : customReportGroupSelection.delete(id));
    const text = document.createElement("span"); text.textContent = label;
    entry.append(checkbox, text); container.append(entry);
  }
}

function resetCustomReportGroup() {
  editingCustomReportGroupId = ""; customReportGroupSelection.clear();
  document.getElementById("customReportGroupName").value = "";
  document.getElementById("customReportGroupSearch").value = "";
  renderCustomReportGroupDevices();
}

function renderCustomReportGroups() {
  renderCustomReportGroupDevices();
  const list = document.getElementById("customReportGroupList"); list.replaceChildren();
  for (const group of customReportGroupsByProject[state.configProjectName] || []) {
    const row = document.createElement("div"); row.className = "mapping-row";
    const label = document.createElement("span"); label.textContent = `${group.name} (${group.deviceIds.length} devices)`;
    const edit = makeReportLinkAction("Edit", () => {
      editingCustomReportGroupId = group.id; customReportGroupSelection.clear(); group.deviceIds.forEach((id) => customReportGroupSelection.add(String(id)));
      document.getElementById("customReportGroupName").value = group.name; renderCustomReportGroupDevices();
    });
    const remove = makeReportLinkAction("Delete", async () => {
      if (!window.confirm(`Delete custom group ${group.name}?`)) return;
      try { const payload = await requestJson(buildAppApiPath("projects", state.configProjectName, "custom-report-groups", group.id), { method: "DELETE" }); applyProjectConfigurationPayload(state.configProjectName, payload); resetCustomReportGroup(); renderReportLinkControls(); }
      catch (error) { setStatus(`Could not delete group: ${error.message}`, true); }
    });
    row.append(label, edit, remove); list.append(row);
  }
}

async function saveCustomReportGroup() {
  if (!state.configProjectName) { setStatus("Select a project first.", true); return; }
  try {
    const payload = await requestJson(buildAppApiPath("projects", state.configProjectName, "custom-report-groups"), { method: "PUT", body: { id: editingCustomReportGroupId, name: document.getElementById("customReportGroupName").value, deviceIds: [...customReportGroupSelection] } });
    applyProjectConfigurationPayload(state.configProjectName, payload); resetCustomReportGroup(); renderReportLinkControls(); setStatus("Custom report group saved.");
  } catch (error) { setStatus(`Could not save group: ${error.message}`, true); }
}

function renderReportLinkGroupOptions(selectedGroupId = reportLinkGroupSelect.value) {
  const safeSelectedGroupId = String(selectedGroupId || "").trim();
  const groups = getReportLinkGroups();
  reportLinkGroupSelect.innerHTML = [
    '<option value="">Select group</option>',
    ...groups.map((group) => {
      const groupId = String(group?.id || "");
      const selected = groupId === safeSelectedGroupId ? " selected" : "";
      return `<option value="${escapeHtml(groupId)}"${selected}>${escapeHtml(group?.name || groupId)}</option>`;
    }),
  ].join("");
}

function suggestReportLinkSlug() {
  if (state.reportLinkSlugEdited || state.editingReportLinkSlug) {
    return;
  }
  const group = getReportLinkGroups().find(
    (item) => String(item?.id || "") === String(reportLinkGroupSelect.value || "")
  );
  if (!group) {
    reportLinkSlugInput.value = "";
    return;
  }
  reportLinkSlugInput.value = slugifyReportLinkPart(
    `${getProjectDisplayName(state.configProjectName)}-${group.name || group.id}-${reportLinkSideSelect.value}`
  );
}

function renderReportLinkCustomDates() {
  reportLinkCustomDates.classList.toggle("hidden", reportLinkRangeSelect.value !== "custom");
}

function normalizeReportLinkRecord(link) {
  return {
    id: String(link?.id || ""),
    slug: String(link?.slug || ""),
    projectName: String(link?.projectName || ""),
    groupType: String(link?.groupType || ""),
    groupId: String(link?.groupId || ""),
    groupName: String(link?.groupName || ""),
    side: link?.groupType === "custom" ? "ALL" : normalizeElectricalSide(link?.side),
    range: String(link?.range || "today"),
    startDate: String(link?.startDate || ""),
    endDate: String(link?.endDate || ""),
    reportType: String(link?.reportType || "histvalues"),
    autorun: Boolean(link?.autorun),
    enabled: Boolean(link?.enabled),
  };
}

async function loadReportLinks(projectName = state.configProjectName) {
  const safeProjectName = String(projectName || "").trim();
  if (!safeProjectName) {
    state.reportLinks = [];
    return [];
  }
  const payload = await requestJson(buildAppApiPath("projects", safeProjectName, "report-links"));
  state.reportLinks = (Array.isArray(payload) ? payload : [])
    .map(normalizeReportLinkRecord)
    .sort((left, right) => compareTextValues(left.slug, right.slug));
  return state.reportLinks;
}

function buildShortReportUrl(slug) {
  return `${window.location.origin}/r/${encodeURIComponent(String(slug || ""))}`;
}

function getReportLinkRangeLabel(link) {
  const labels = {
    today: "Today",
    yesterday: "Yesterday",
    thismonth: "This Month",
    lastmonth: "Last Month",
    last7: "Last 7 Days",
    last30: "Last 30 Days",
    last6: "Last 6 Months",
    last365: "Last 365 Days",
    lastyear: "Last Year",
  };
  if (link.range === "custom") {
    return `${link.startDate || "?"} to ${link.endDate || "?"}`;
  }
  return labels[link.range] || link.range;
}

function makeReportLinkAction(label, handler, { disabled = false } = {}) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "secondary-button";
  button.textContent = label;
  button.disabled = disabled;
  button.addEventListener("click", handler);
  return button;
}

function renderReportLinkList() {
  reportLinkCount.textContent = `${state.reportLinks.length} link(s)`;
  reportLinkList.innerHTML = "";
  if (!state.configProjectName) {
    reportLinkList.innerHTML = '<div class="config-empty">Select a project before managing report links.</div>';
    return;
  }
  if (!state.reportLinks.length) {
    reportLinkList.innerHTML = '<div class="config-empty">No short report links configured for this project.</div>';
    return;
  }

  state.reportLinks.forEach((link) => {
    const row = document.createElement("div");
    row.className = `report-link-row${link.enabled ? "" : " report-link-disabled"}`;

    const identity = document.createElement("div");
    const url = document.createElement("div");
    url.className = "report-link-url";
    url.textContent = `/r/${link.slug}`;
    const stateText = document.createElement("div");
    stateText.className = "config-device-subtext";
    stateText.textContent = link.enabled ? "Enabled" : "Disabled";
    identity.append(url, stateText);

    const details = document.createElement("div");
    const groupLabel = document.createElement("div");
    groupLabel.className = "config-device-name";
    groupLabel.textContent = `${link.groupName || "Missing group"} | ${link.side}`;
    const options = document.createElement("div");
    options.className = "config-device-subtext";
    options.textContent = `${link.groupType === "custom" ? "Custom Group" : link.groupType === "main-intake" ? "Main Intake" : "Substation"} | ${getReportLinkRangeLabel(link)} | ${link.reportType}${link.autorun ? " | Auto-run" : ""}`;
    details.append(groupLabel, options);

    const actions = document.createElement("div");
    actions.className = "report-link-actions";
    actions.append(
      makeReportLinkAction("Copy", () => copyReportLink(link)),
      makeReportLinkAction("Open", () => window.open(buildShortReportUrl(link.slug), "_blank", "noopener"), {
        disabled: !link.enabled,
      }),
      makeReportLinkAction("Edit", () => editReportLink(link)),
      makeReportLinkAction(link.enabled ? "Disable" : "Enable", () => toggleReportLink(link)),
      makeReportLinkAction("Delete", () => removeReportLink(link))
    );

    row.append(identity, details, actions);
    reportLinkList.appendChild(row);
  });
}

function renderReportLinkControls() {
  renderReportLinkGroupOptions();
  updateReportLinkSideControl();
  renderCustomReportGroups();
  renderReportLinkCustomDates();
  suggestReportLinkSlug();
  renderReportLinkList();
}

function resetReportLinkForm() {
  state.editingReportLinkSlug = "";
  state.reportLinkSlugEdited = false;
  reportLinkSlugInput.value = "";
  reportLinkGroupTypeSelect.value = "substation";
  reportLinkSideSelect.value = "HT";
  reportLinkRangeSelect.value = "today";
  reportLinkTypeSelect.value = "histvalues";
  reportLinkStartDate.value = "";
  reportLinkEndDate.value = "";
  reportLinkAutorunCheckbox.checked = true;
  reportLinkEnabledCheckbox.checked = true;
  saveReportLinkButton.textContent = "Create Link";
  cancelReportLinkEditButton.classList.add("hidden");
  renderReportLinkControls();
}

function editReportLink(link) {
  state.editingReportLinkSlug = link.slug;
  state.reportLinkSlugEdited = true;
  reportLinkSlugInput.value = link.slug;
  reportLinkGroupTypeSelect.value = link.groupType;
  updateReportLinkSideControl();
  renderReportLinkGroupOptions(link.groupId);
  reportLinkGroupSelect.value = link.groupId;
  reportLinkSideSelect.value = link.side;
  reportLinkRangeSelect.value = link.range;
  reportLinkTypeSelect.value = link.reportType;
  reportLinkStartDate.value = link.startDate;
  reportLinkEndDate.value = link.endDate;
  reportLinkAutorunCheckbox.checked = link.autorun;
  reportLinkEnabledCheckbox.checked = link.enabled;
  saveReportLinkButton.textContent = "Save Link";
  cancelReportLinkEditButton.classList.remove("hidden");
  renderReportLinkCustomDates();
  reportLinkSlugInput.focus();
}

function getReportLinkFormPayload() {
  return {
    slug: slugifyReportLinkPart(reportLinkSlugInput.value),
    projectName: state.configProjectName,
    groupType: reportLinkGroupTypeSelect.value,
    groupId: reportLinkGroupSelect.value,
    side: reportLinkSideSelect.value,
    range: reportLinkRangeSelect.value,
    startDate: reportLinkStartDate.value,
    endDate: reportLinkEndDate.value,
    reportType: reportLinkTypeSelect.value,
    autorun: reportLinkAutorunCheckbox.checked,
    enabled: reportLinkEnabledCheckbox.checked,
  };
}

async function saveReportLink() {
  const payload = getReportLinkFormPayload();
  if (!payload.projectName || !payload.slug || !payload.groupId || !payload.side) {
    setStatus("Select a project, group, side, and short link name.", true);
    return;
  }
  if (payload.range === "custom" && (!payload.startDate || !payload.endDate)) {
    setStatus("Custom report links require a start and end date.", true);
    return;
  }

  const editingSlug = state.editingReportLinkSlug;
  try {
    await requestJson(
      editingSlug
        ? buildAppApiPath("report-links", editingSlug)
        : buildAppApiPath("projects", state.configProjectName, "report-links"),
      { method: editingSlug ? "PUT" : "POST", body: payload }
    );
    await loadReportLinks(state.configProjectName);
    resetReportLinkForm();
    setStatus(`Report link /r/${payload.slug} ${editingSlug ? "updated" : "created"}.`);
  } catch (error) {
    setStatus(`Failed to save report link. ${error.message}`, true);
  }
}

async function copyReportLink(link) {
  const url = buildShortReportUrl(link.slug);
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
    } else {
      const input = document.createElement("textarea");
      input.value = url;
      input.style.position = "fixed";
      input.style.opacity = "0";
      document.body.appendChild(input);
      input.select();
      document.execCommand("copy");
      input.remove();
    }
    setStatus(`Copied ${url}`);
  } catch (error) {
    setStatus(`Unable to copy the link. ${error.message}`, true);
  }
}

async function toggleReportLink(link) {
  try {
    await requestJson(buildAppApiPath("report-links", link.slug), {
      method: "PUT",
      body: { ...link, enabled: !link.enabled },
    });
    await loadReportLinks(state.configProjectName);
    renderReportLinkList();
    setStatus(`Report link /r/${link.slug} ${link.enabled ? "disabled" : "enabled"}.`);
  } catch (error) {
    setStatus(`Failed to update report link. ${error.message}`, true);
  }
}

async function removeReportLink(link) {
  if (!window.confirm(`Delete report link /r/${link.slug}?`)) {
    return;
  }
  try {
    await requestJson(buildAppApiPath("report-links", link.slug), { method: "DELETE" });
    await loadReportLinks(state.configProjectName);
    if (state.editingReportLinkSlug === link.slug) {
      resetReportLinkForm();
    } else {
      renderReportLinkList();
    }
    setStatus(`Report link /r/${link.slug} deleted.`);
  } catch (error) {
    setStatus(`Failed to delete report link. ${error.message}`, true);
  }
}

async function addSubstationForConfigProject() {
  if (!state.configProjectName) {
    setStatus("Select a project on the Configuration page before adding a substation.", true);
    return;
  }

  const substationName = normalizeSubstationName(substationNameInput?.value);
  if (!substationName) {
    setStatus("Enter a substation name before adding it.", true);
    return;
  }

  const config = getProjectSubstationConfig(state.configProjectName);
  if (config.substations.some((substation) => substation?.name === substationName)) {
    setStatus(`Substation "${substationName}" already exists for this project.`, true);
    return;
  }

  try {
    const payload = await requestJson(buildAppApiPath("projects", state.configProjectName, "substations"), {
      method: "POST",
      body: { name: substationName },
    });
    setProjectSubstationConfig(
      state.configProjectName,
      normalizeSubstationApiConfig(state.configProjectName, payload)
    );
    syncLoadedDevicesForProject(state.configProjectName);
    substationNameInput.value = "";
    renderConfigPage();
    setStatus(`Substation "${substationName}" added.`);
  } catch (error) {
    setStatus(`Failed to add substation. ${error.message}`, true);
  }
}

async function assignDevicesToProjectSubstation(projectName, deviceIds, substationId = "", side = "") {
  const safeProjectName = String(projectName || "").trim();
  const safeDeviceIds = (Array.isArray(deviceIds) ? deviceIds : [])
    .map((deviceId) => String(deviceId || "").trim())
    .filter(Boolean);
  if (!safeProjectName || !safeDeviceIds.length) {
    return 0;
  }

  const payload = await requestJson(buildAppApiPath("projects", safeProjectName, "device-substations"), {
    method: "PUT",
    body: {
      deviceIds: safeDeviceIds,
      substationId: String(substationId || "").trim() || null,
      side: normalizeElectricalSide(side) || null,
    },
  });
  setProjectSubstationConfig(
    safeProjectName,
    normalizeSubstationApiConfig(safeProjectName, payload)
  );
  syncLoadedDevicesForProject(safeProjectName);
  return safeDeviceIds.length;
}

async function assignSelectedDevicesToSubstation() {
  if (!state.configProjectName) {
    setStatus("Select a project on the Configuration page before mapping devices.", true);
    return;
  }
  if (!state.configSelectedDeviceIds.size) {
    setStatus("Select at least one device before assigning a substation.", true);
    return;
  }

  const selectedSubstationId = String(substationAssignmentSelect?.value || "").trim();
  const selectedSide = normalizeElectricalSide(substationSideSelect?.value);
  if (!selectedSubstationId) {
    setStatus("Choose a substation before assigning the selected devices.", true);
    return;
  }
  if (!selectedSide) {
    setStatus("Choose an HT or LV side before assigning the selected devices.", true);
    return;
  }

  try {
    const mappedCount = await assignDevicesToProjectSubstation(
      state.configProjectName,
      [...state.configSelectedDeviceIds],
      selectedSubstationId,
      selectedSide
    );
    const selectedSubstation = getProjectSubstationById(state.configProjectName, selectedSubstationId);
    renderConfigPage();
    setStatus(
      `Mapped ${mappedCount} device(s) to "${selectedSubstation?.name || selectedSubstationId}" (${selectedSide}).`
    );
  } catch (error) {
    setStatus(`Failed to map devices. ${error.message}`, true);
  }
}

async function clearSelectedDeviceSubstations() {
  if (!state.configProjectName) {
    setStatus("Select a project on the Configuration page before clearing mappings.", true);
    return;
  }
  if (!state.configSelectedDeviceIds.size) {
    setStatus("Select at least one device before clearing its substation mapping.", true);
    return;
  }

  try {
    const clearedCount = await assignDevicesToProjectSubstation(
      state.configProjectName,
      [...state.configSelectedDeviceIds],
      ""
    );
    renderConfigPage();
    setStatus(`Cleared substation mapping for ${clearedCount} device(s).`);
  } catch (error) {
    setStatus(`Failed to clear substation mappings. ${error.message}`, true);
  }
}

async function assignSelectedDevicesToMainIntake() {
  if (!state.configProjectName) {
    setStatus("Select a project on the Configuration page before mapping main intakes.", true);
    return;
  }
  if (!state.configSelectedDeviceIds.size) {
    setStatus("Select at least one device before assigning a main intake.", true);
    return;
  }

  const selectedMainIntakeId = String(mainIntakeAssignmentSelect?.value || "").trim();
  const selectedSide = normalizeElectricalSide(mainIntakeSideSelect?.value);
  if (!selectedMainIntakeId) {
    setStatus("Choose a main intake before assigning the selected devices.", true);
    return;
  }
  if (!selectedSide) {
    setStatus("Choose an HT or LV side before assigning the selected devices.", true);
    return;
  }

  try {
    const mappedCount = await saveMainIntakeMappingForProject(
      state.configProjectName,
      [...state.configSelectedDeviceIds],
      selectedMainIntakeId,
      selectedSide
    );
    const selectedMainIntake = getProjectMainIntakeById(state.configProjectName, selectedMainIntakeId);
    renderConfigPage();
    setStatus(
      `Mapped ${mappedCount} device(s) to main intake "${selectedMainIntake?.name || selectedMainIntakeId}" (${selectedSide}).`
    );
  } catch (error) {
    setStatus(`Failed to map main intake devices. ${error.message}`, true);
  }
}

async function clearSelectedDeviceMainIntakes() {
  if (!state.configProjectName) {
    setStatus("Select a project on the Configuration page before clearing main intake mappings.", true);
    return;
  }
  if (!state.configSelectedDeviceIds.size) {
    setStatus("Select at least one device before clearing its main intake mapping.", true);
    return;
  }

  try {
    const clearedCount = await saveMainIntakeMappingForProject(
      state.configProjectName,
      [...state.configSelectedDeviceIds],
      ""
    );
    renderConfigPage();
    setStatus(`Cleared main intake mapping for ${clearedCount} device(s).`);
  } catch (error) {
    setStatus(`Failed to clear main intake mappings. ${error.message}`, true);
  }
}

async function removeSubstationDefinition(projectName, substationId) {
  const safeProjectName = String(projectName || "").trim();
  const safeSubstationId = String(substationId || "").trim();
  if (!safeProjectName || !safeSubstationId) {
    return;
  }

  const removedSubstation = getProjectSubstationById(safeProjectName, safeSubstationId);
  try {
    const payload = await requestJson(
      buildAppApiPath("projects", safeProjectName, "substations", safeSubstationId),
      { method: "DELETE" }
    );
    setProjectSubstationConfig(
      safeProjectName,
      normalizeSubstationApiConfig(safeProjectName, payload)
    );
    await loadReportLinks(safeProjectName);
    syncLoadedDevicesForProject(safeProjectName);
    renderConfigPage();
    setStatus(`Substation "${removedSubstation?.name || safeSubstationId}" removed.`);
  } catch (error) {
    setStatus(`Failed to remove substation. ${error.message}`, true);
  }
}

async function removeMainIntakeDefinition(projectName, mainIntakeId) {
  const safeProjectName = String(projectName || "").trim();
  const safeMainIntakeId = String(mainIntakeId || "").trim();
  if (!safeProjectName || !safeMainIntakeId) {
    return;
  }

  const removedMainIntake = getProjectMainIntakeById(safeProjectName, safeMainIntakeId);
  try {
    const payload = await requestJson(
      buildAppApiPath("projects", safeProjectName, "main-intakes", safeMainIntakeId),
      { method: "DELETE" }
    );
    setProjectSubstationConfig(
      safeProjectName,
      normalizeSubstationApiConfig(safeProjectName, payload)
    );
    await loadReportLinks(safeProjectName);
    syncLoadedDevicesForProject(safeProjectName);
    renderConfigPage();
    setStatus(`Main intake "${removedMainIntake?.name || safeMainIntakeId}" removed.`);
  } catch (error) {
    setStatus(`Failed to remove main intake. ${error.message}`, true);
  }
}

function getDeviceSite(device) {
  const siteText = String(device?.site || "").trim();
  return siteText || "Unassigned";
}

function normalizeDeviceSite(deviceLike) {
  const candidates = [
    deviceLike?.substation,
    deviceLike?.substationName,
    deviceLike?.substation_name,
    deviceLike?.Substation,
    deviceLike?.["Substation Name"],
    deviceLike?.site,
    deviceLike?.siteName,
    deviceLike?.site_name,
    deviceLike?.Site,
    deviceLike?.location,
    deviceLike?.Location,
    deviceLike?.station,
    deviceLike?.stationName,
    deviceLike?.area,
    deviceLike?.region,
  ];
  const siteValue = candidates.find((value) => String(value || "").trim());
  return String(siteValue || "Unassigned").trim();
}

function getAvailableSites() {
  return Array.from(
    new Set((Array.isArray(state.devices) ? state.devices : []).map((device) => getDeviceSite(device)))
  ).sort((left, right) => left.localeCompare(right));
}

function compareTextValues(left, right) {
  return String(left || "").localeCompare(String(right || ""), undefined, {
    numeric: true,
    sensitivity: "base",
  });
}

function getDeviceRecordById(deviceId, devices = state.devices) {
  const safeDeviceId = String(deviceId || "");
  const devicePool =
    Array.isArray(devices) && devices.length
      ? devices
      : [...(Array.isArray(state.devices) ? state.devices : []), ...(Array.isArray(state.configDevices) ? state.configDevices : [])];
  return devicePool.find(
    (device) => String(device?.devid || "") === safeDeviceId
  ) || null;
}

function getDeviceSubstation(deviceOrId, devices = state.devices) {
  if (deviceOrId && typeof deviceOrId === "object") {
    return getDeviceSite(deviceOrId);
  }
  return getDeviceSite(getDeviceRecordById(deviceOrId, devices));
}

function compareDeviceEntriesBySubstation(leftEntry, rightEntry) {
  return (
    compareTextValues(leftEntry?.substation, rightEntry?.substation) ||
    compareTextValues(leftEntry?.label, rightEntry?.label) ||
    compareTextValues(leftEntry?.deviceId, rightEntry?.deviceId)
  );
}

function compareNominalReportEntries(leftEntry, rightEntry, includeDate = true) {
  return (
    compareTextValues(leftEntry?.row?.Substation, rightEntry?.row?.Substation) ||
    compareTextValues(leftEntry?.row?.Device, rightEntry?.row?.Device) ||
    (includeDate ? compareTextValues(leftEntry?.row?.Date, rightEntry?.row?.Date) : 0)
  );
}

function getFilteredConfigDevices() {
  const searchFilter = String(state.configDeviceSearch || "").trim().toLowerCase();
  return (Array.isArray(state.configDevices) ? state.configDevices : []).filter((device) => {
    const deviceText =
      `${device?.name || ""} ${device?.devid || ""} ${device?.customLabel || ""} ${getDeviceSite(device)} ${getProjectAssignedSubstationSide(state.configProjectName, device?.devid)} ${getProjectAssignedMainIntake(state.configProjectName, device?.devid)} ${getProjectAssignedMainIntakeSide(state.configProjectName, device?.devid)}`.toLowerCase();
    return !searchFilter || deviceText.includes(searchFilter);
  });
}

function getFilteredCompactMappingDevices(mappingType) {
  const searchValue = mappingType === "main-intake"
    ? state.mainIntakeDeviceSearch
    : state.substationDeviceSearch;
  const searchFilter = String(searchValue || "").trim().toLowerCase();
  return (Array.isArray(state.configDevices) ? state.configDevices : []).filter((device) => {
    const deviceId = String(device?.devid || "");
    const reportLabel = String(device?.customLabel || "");
    const mappingText = mappingType === "main-intake"
      ? `${getProjectAssignedMainIntake(state.configProjectName, deviceId)} ${getProjectAssignedMainIntakeSide(state.configProjectName, deviceId)}`
      : `${getProjectAssignedSubstation(state.configProjectName, deviceId)} ${getProjectAssignedSubstationSide(state.configProjectName, deviceId)}`;
    const searchableText = `${device?.name || ""} ${deviceId} ${reportLabel} ${mappingText}`.toLowerCase();
    return !searchFilter || searchableText.includes(searchFilter);
  });
}

function renderCompactMappingDeviceList(mappingType) {
  const isMainIntake = mappingType === "main-intake";
  const listElement = isMainIntake ? mainIntakeDeviceList : substationDeviceList;
  const countElement = isMainIntake ? mainIntakeDeviceCount : substationDeviceCount;
  const filteredDevices = getFilteredCompactMappingDevices(mappingType);
  countElement.textContent = `${filteredDevices.length} device(s)`;
  listElement.innerHTML = "";

  if (!filteredDevices.length) {
    listElement.innerHTML = '<div class="config-empty">No devices match the current filter.</div>';
    return;
  }

  filteredDevices.forEach((device) => {
    const deviceId = String(device?.devid || "");
    const reportLabel = String(device?.customLabel || "").trim();
    const groupName = isMainIntake
      ? getProjectAssignedMainIntake(state.configProjectName, deviceId)
      : getProjectAssignedSubstation(state.configProjectName, deviceId);
    const side = isMainIntake
      ? getProjectAssignedMainIntakeSide(state.configProjectName, deviceId)
      : getProjectAssignedSubstationSide(state.configProjectName, deviceId);

    const row = document.createElement("label");
    row.className = `compact-device-row${state.configSelectedDeviceIds.has(deviceId) ? " selected" : ""}`;

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = state.configSelectedDeviceIds.has(deviceId);
    checkbox.addEventListener("change", (event) => {
      if (event.target.checked) {
        state.configSelectedDeviceIds.add(deviceId);
      } else {
        state.configSelectedDeviceIds.delete(deviceId);
      }
      renderConfigDeviceSelectionViews();
      updateConfigMetricCurrentThresholds();
    });

    const identity = document.createElement("span");
    identity.className = "compact-device-identity";
    const name = document.createElement("span");
    name.className = "config-device-name";
    name.textContent = String(device?.name || deviceId);
    const id = document.createElement("span");
    id.className = "config-device-subtext";
    id.textContent = deviceId;
    identity.append(name, id);

    const details = document.createElement("span");
    details.className = "compact-device-details";
    const label = document.createElement("span");
    label.className = "compact-report-label";
    label.textContent = reportLabel || "No report label";
    const mapping = document.createElement("span");
    mapping.className = "config-device-subtext";
    mapping.textContent = `${groupName || "Unassigned"}${side ? ` | ${side}` : ""}`;
    details.append(label, mapping);

    row.append(checkbox, identity, details);
    listElement.appendChild(row);
  });
}

function renderConfigDeviceSelectionViews() {
  renderConfigDeviceList();
  renderCompactMappingDeviceList("substation");
  renderCompactMappingDeviceList("main-intake");
}

function setCompactFilteredDeviceSelection(mappingType, selected) {
  getFilteredCompactMappingDevices(mappingType).forEach((device) => {
    if (selected) {
      state.configSelectedDeviceIds.add(device.devid);
    } else {
      state.configSelectedDeviceIds.delete(device.devid);
    }
  });
  renderConfigDeviceSelectionViews();
  updateConfigMetricCurrentThresholds();
}

function renderConfigDeviceList() {
  const filteredDevices = getFilteredConfigDevices();
  configDeviceCount.textContent = `${filteredDevices.length} filtered device(s)`;
  configDeviceList.innerHTML = "";

  if (!filteredDevices.length) {
    configDeviceList.innerHTML = '<div class="config-empty">No devices match the current filter.</div>';
    return;
  }

  filteredDevices.forEach((device) => {
    const row = document.createElement("div");
    row.className = "config-device-row";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = state.configSelectedDeviceIds.has(device.devid);
    checkbox.addEventListener("change", (event) => {
      if (event.target.checked) {
        state.configSelectedDeviceIds.add(device.devid);
      } else {
        state.configSelectedDeviceIds.delete(device.devid);
      }
      renderConfigDeviceSelectionViews();
      updateConfigMetricCurrentThresholds();
    });

    const meta = document.createElement("div");
    meta.className = "config-device-meta";
    meta.innerHTML = `
      <div class="config-device-name">${escapeHtml(device.name || device.devid || "")}</div>
      <div class="config-device-subtext">${escapeHtml(device.devid || "")}</div>
    `;

    const labelField = document.createElement("label");
    labelField.className = "config-device-mapping";
    labelField.innerHTML = `<span class="field-label">Report Label</span>`;

    const labelInput = document.createElement("input");
    labelInput.type = "text";
    labelInput.className = "input-control";
    labelInput.placeholder = "Optional short label";
    labelInput.value = String(device?.customLabel || "").trim();
    labelInput.addEventListener("change", async (event) => {
      const nextLabel = String(event.target.value || "").trim();
      try {
        const savedLabel = await saveDeviceLabelForProject(state.configProjectName, device.devid, nextLabel);
        renderConfigPage();
        setStatus(
          savedLabel
            ? `Saved label "${savedLabel}" for ${device.name || device.devid}.`
            : `Cleared label for ${device.name || device.devid}.`
        );
      } catch (error) {
        setStatus(`Failed to save device label. ${error.message}`, true);
        renderConfigPage();
      }
    });
    labelField.appendChild(labelInput);

    const mappingField = document.createElement("div");
    mappingField.className = "config-device-mapping";
    mappingField.innerHTML = `<span class="field-label">Substation / Side</span>`;

    const mappingControls = document.createElement("span");
    mappingControls.className = "mapping-control-pair";

    const mappingSelect = document.createElement("select");
    mappingSelect.className = "input-control";
    mappingSelect.setAttribute("aria-label", "Substation");
    mappingSelect.innerHTML = buildSubstationOptionMarkup(
      state.configProjectName,
      getProjectAssignedSubstationId(state.configProjectName, device.devid)
    );
    mappingSelect.addEventListener("change", async (event) => {
      const nextSubstationId = String(event.target.value || "").trim();
      try {
        await assignDevicesToProjectSubstation(
          state.configProjectName,
          [device.devid],
          nextSubstationId,
          nextSubstationId ? substationDeviceSideSelect.value : ""
        );
        const nextSubstation = getProjectSubstationById(state.configProjectName, nextSubstationId);
        renderConfigPage();
        setStatus(
          nextSubstationId
            ? `Mapped ${device.name || device.devid} to "${nextSubstation?.name || nextSubstationId}".`
            : `Cleared substation mapping for ${device.name || device.devid}.`
        );
      } catch (error) {
        setStatus(`Failed to update substation mapping. ${error.message}`, true);
        renderConfigPage();
      }
    });

    const substationDeviceSideSelect = document.createElement("select");
    substationDeviceSideSelect.className = "input-control";
    substationDeviceSideSelect.setAttribute("aria-label", "Substation electrical side");
    substationDeviceSideSelect.innerHTML = buildElectricalSideOptionMarkup(
      getProjectAssignedSubstationSide(state.configProjectName, device.devid)
    );
    substationDeviceSideSelect.addEventListener("change", async (event) => {
      const substationId = String(mappingSelect.value || "").trim();
      if (!substationId) {
        event.target.value = "";
        setStatus("Assign a substation before selecting its electrical side.", true);
        return;
      }
      try {
        await assignDevicesToProjectSubstation(
          state.configProjectName,
          [device.devid],
          substationId,
          event.target.value
        );
        renderConfigPage();
        setStatus(
          `Set ${device.name || device.devid} to ${normalizeElectricalSide(event.target.value) || "an unspecified side"}.`
        );
      } catch (error) {
        setStatus(`Failed to update substation side. ${error.message}`, true);
        renderConfigPage();
      }
    });
    mappingControls.appendChild(mappingSelect);
    mappingControls.appendChild(substationDeviceSideSelect);
    mappingField.appendChild(mappingControls);

    const mainIntakeField = document.createElement("div");
    mainIntakeField.className = "config-device-mapping";
    mainIntakeField.innerHTML = `<span class="field-label">Main Intake / Side</span>`;

    const mainIntakeControls = document.createElement("span");
    mainIntakeControls.className = "mapping-control-pair";

    const mainIntakeSelect = document.createElement("select");
    mainIntakeSelect.className = "input-control";
    mainIntakeSelect.setAttribute("aria-label", "Main intake");
    mainIntakeSelect.innerHTML = buildMainIntakeOptionMarkup(
      state.configProjectName,
      getProjectAssignedMainIntakeId(state.configProjectName, device.devid)
    );
    mainIntakeSelect.addEventListener("change", async (event) => {
      const nextMainIntakeId = String(event.target.value || "").trim();
      try {
        await saveMainIntakeMappingForProject(
          state.configProjectName,
          [device.devid],
          nextMainIntakeId,
          nextMainIntakeId ? mainIntakeDeviceSideSelect.value : ""
        );
        const nextMainIntake = getProjectMainIntakeById(state.configProjectName, nextMainIntakeId);
        renderConfigPage();
        setStatus(
          nextMainIntakeId
            ? `Mapped ${device.name || device.devid} to main intake "${nextMainIntake?.name || nextMainIntakeId}".`
            : `Cleared main intake mapping for ${device.name || device.devid}.`
        );
      } catch (error) {
        setStatus(`Failed to update main intake mapping. ${error.message}`, true);
        renderConfigPage();
      }
    });

    const mainIntakeDeviceSideSelect = document.createElement("select");
    mainIntakeDeviceSideSelect.className = "input-control";
    mainIntakeDeviceSideSelect.setAttribute("aria-label", "Main intake electrical side");
    mainIntakeDeviceSideSelect.innerHTML = buildElectricalSideOptionMarkup(
      getProjectAssignedMainIntakeSide(state.configProjectName, device.devid)
    );
    mainIntakeDeviceSideSelect.addEventListener("change", async (event) => {
      const mainIntakeId = String(mainIntakeSelect.value || "").trim();
      if (!mainIntakeId) {
        event.target.value = "";
        setStatus("Assign a main intake before selecting its electrical side.", true);
        return;
      }
      try {
        await saveMainIntakeMappingForProject(
          state.configProjectName,
          [device.devid],
          mainIntakeId,
          event.target.value
        );
        renderConfigPage();
        setStatus(
          `Set ${device.name || device.devid} to ${normalizeElectricalSide(event.target.value) || "an unspecified side"}.`
        );
      } catch (error) {
        setStatus(`Failed to update main intake side. ${error.message}`, true);
        renderConfigPage();
      }
    });
    mainIntakeControls.appendChild(mainIntakeSelect);
    mainIntakeControls.appendChild(mainIntakeDeviceSideSelect);
    mainIntakeField.appendChild(mainIntakeControls);

    row.appendChild(checkbox);
    row.appendChild(meta);
    row.appendChild(labelField);
    row.appendChild(mappingField);
    row.appendChild(mainIntakeField);
    configDeviceList.appendChild(row);
  });
}

function renderConfigFilteredControls() {
  renderConfigDeviceSelectionViews();
  renderTransformerDeviceOptions();
  updateConfigMetricCurrentThresholds();
}

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function getConfigFormThresholds() {
  const thresholds = {};
  getConfigMetricDefinitions().forEach((definition) => {
    const minInput = document.getElementById(getConfigMetricInputId(definition.key, "min"));
    const maxInput = document.getElementById(getConfigMetricInputId(definition.key, "max"));
    thresholds[definition.key] = {
      min: Number.parseFloat(minInput?.value ?? ""),
      max: Number.parseFloat(maxInput?.value ?? ""),
    };
  });
  return thresholds;
}

async function applyThresholdConfigToSelectedDevices() {
  if (!state.configSelectedDeviceIds.size) {
    setStatus("Select at least one device on the Configuration page.", true);
    return;
  }

  const thresholds = getConfigFormThresholds();
  const hasInvalidRange = Object.values(thresholds).some((range) =>
    !Number.isFinite(range?.min) || !Number.isFinite(range?.max) || range.min > range.max
  );
  if (hasInvalidRange) {
    setStatus("Configuration values must have numeric min/max thresholds with min <= max.", true);
    return;
  }

  const projectThresholds = getProjectThresholdOverrides(state.configProjectName);
  state.configSelectedDeviceIds.forEach((deviceId) => {
    projectThresholds[deviceId] = JSON.parse(JSON.stringify(thresholds));
  });
  try {
    await saveThresholdOverrides();
    renderConfigDeviceList();
    updateConfigMetricCurrentThresholds();
    setStatus(`Applied configuration to ${state.configSelectedDeviceIds.size} device(s).`);
  } catch (error) {
    setStatus(`Configuration save failed. ${error.message}`, true);
  }
}

async function applyMonthlyThresholdsToSelectedDevices() {
  if (!state.configProjectName) {
    setStatus("Select a project on the Configuration page before applying month averages.", true);
    return;
  }

  if (!state.configSelectedDeviceIds.size) {
    setStatus("Select at least one device on the Configuration page.", true);
    return;
  }

  const monthRange = getMonthRangeFromInput(monthlyThresholdMonth?.value);
  if (!monthRange) {
    setStatus("Select a valid source month before applying month averages.", true);
    return;
  }

  const selectedDeviceIds = [...state.configSelectedDeviceIds];
  setStatus(`Deriving thresholds from ${monthRange.label} daily aggregates...`);

  try {
    const readings = await fetchMonthlyThresholdReadings(
      state.configProjectName,
      selectedDeviceIds,
      monthRange
    );
    const summary = applyDerivedThresholdsFromMonthlyReadings(
      readings,
      selectedDeviceIds,
      monthRange
    );

    if (!summary.appliedDeviceCount) {
      setStatus(
        `No usable monthly readings were found for the selected devices in ${monthRange.label}.`,
        true
      );
      return;
    }

    await saveThresholdOverrides();
    renderConfigDeviceList();
    updateConfigMetricCurrentThresholds();
    setStatus(
      `Applied ${summary.appliedMetricCount} derived thresholds to ` +
      `${summary.appliedDeviceCount} device(s) using ${monthRange.label}.`
    );
  } catch (error) {
    setStatus(`Monthly threshold update failed. ${error.message}`, true);
  }
}

async function fetchMonthlyThresholdReadings(projectName, deviceIds, monthRange) {
  const metricDefinitions = getMonthlyThresholdMetricDefinitions();
  if (!metricDefinitions.length) {
    return [];
  }

  const filters = {
    type: "histvalues",
    range: "custom",
    startDate: monthRange?.startDate,
    endDate: monthRange?.endDate,
  };

  state.latestApiUrls = [];
  const requests = [];

  deviceIds.forEach((deviceId) => {
    metricDefinitions.forEach((definition) => {
      requests.push(
        async () => {
          const requestUrl = buildHistoryUrl(projectName, deviceId, filters, {
            metric: definition.queryValue || definition.key,
            phase: null,
          });
          state.latestApiUrls.push(requestUrl);
          const xmlText = await getText(requestUrl, "application/xml");
          return normalizeNominalValueXml(xmlText, deviceId, definition.key, "");
        }
      );
    });
  });

  const settled = await runTaskPool(requests, {
    concurrency: 8,
    onProgress: ({ completed, total }) => setStatus(`Loading threshold data: ${completed}/${total}`),
  });
  const fulfilled = settled.filter((item) => item.status === "fulfilled");
  if (!fulfilled.length) {
    const builtUrls = state.latestApiUrls.filter(Boolean);
    if (builtUrls.length) {
      console.error("All monthly threshold requests failed. Built URL(s):\n" + builtUrls.join("\n"));
    }
    throw new Error("All monthly threshold requests failed.");
  }

  return fulfilled.flatMap((item) => item.value);
}

function applyDerivedThresholdsFromMonthlyReadings(readings, deviceIds, monthRange) {
  const safeReadings = Array.isArray(readings) ? readings : [];
  const metricDefinitions = getMonthlyThresholdMetricDefinitions();
  const readingsByDevice = new Map();

  safeReadings.forEach((reading) => {
    const deviceId = String(reading?.deviceId || "");
    if (!deviceId) {
      return;
    }
    if (!readingsByDevice.has(deviceId)) {
      readingsByDevice.set(deviceId, []);
    }
    readingsByDevice.get(deviceId).push(reading);
  });

  let appliedDeviceCount = 0;
  let appliedMetricCount = 0;

  deviceIds.forEach((deviceId) => {
    const deviceReadings = readingsByDevice.get(String(deviceId)) || [];
    if (!deviceReadings.length) {
      return;
    }

    const projectThresholds = getProjectThresholdOverrides(state.configProjectName);
    const nextOverride = {
      ...(projectThresholds?.[String(deviceId || "")] || {}),
    };
    let deviceAppliedMetricCount = 0;

    metricDefinitions.forEach((definition) => {
      const summary = summarizeMonthlyMetricReadings(deviceReadings, definition.key);
      if (!summary) {
        return;
      }

      nextOverride[definition.key] = {
        min: summary.avgMin,
        max: summary.avgMax,
        avg: summary.avgAvg,
        sourceMonth: monthRange?.monthValue || "",
        sourceLabel: monthRange?.label || "",
        sampleCount: summary.sampleCount,
      };
      deviceAppliedMetricCount += 1;
    });

    if (!deviceAppliedMetricCount) {
      return;
    }

    projectThresholds[String(deviceId)] = nextOverride;
    appliedDeviceCount += 1;
    appliedMetricCount += deviceAppliedMetricCount;
  });

  return { appliedDeviceCount, appliedMetricCount };
}

function summarizeMonthlyMetricReadings(readings, metricKey) {
  const avgValues = [];
  const minValues = [];
  const maxValues = [];

  (Array.isArray(readings) ? readings : []).forEach((reading) => {
    const metrics = reading?.metrics || {};
    const avgValue = parseNumericValue(metrics[metricKey]);
    const minValue = parseNumericValue(metrics[`${metricKey}_Min`]);
    const maxValue = parseNumericValue(metrics[`${metricKey}_Max`]);

    if (Number.isFinite(avgValue)) {
      avgValues.push(avgValue);
    }
    if (Number.isFinite(minValue)) {
      minValues.push(minValue);
    }
    if (Number.isFinite(maxValue)) {
      maxValues.push(maxValue);
    }
  });

  const avgAvg = calculateNumericAverage(avgValues);
  const avgMin = calculateNumericAverage(minValues);
  const avgMax = calculateNumericAverage(maxValues);

  if (!Number.isFinite(avgAvg) || !Number.isFinite(avgMin) || !Number.isFinite(avgMax) || avgMin > avgMax) {
    return null;
  }

  return {
    avgAvg: Number(avgAvg.toFixed(2)),
    avgMin: Number(avgMin.toFixed(2)),
    avgMax: Number(avgMax.toFixed(2)),
    sampleCount: Math.min(avgValues.length, minValues.length, maxValues.length),
  };
}

function calculateNumericAverage(values) {
  const numericValues = (Array.isArray(values) ? values : []).filter((value) => Number.isFinite(value));
  if (!numericValues.length) {
    return Number.NaN;
  }
  return numericValues.reduce((sum, value) => sum + value, 0) / numericValues.length;
}

async function clearThresholdConfigForSelectedDevices() {
  if (!state.configSelectedDeviceIds.size) {
    setStatus("Select at least one device on the Configuration page.", true);
    return;
  }
  const projectThresholds = getProjectThresholdOverrides(state.configProjectName);
  state.configSelectedDeviceIds.forEach((deviceId) => {
    delete projectThresholds[deviceId];
  });
  try {
    await saveThresholdOverrides();
    renderConfigDeviceList();
    updateConfigMetricCurrentThresholds();
    setStatus(`Cleared custom configuration for ${state.configSelectedDeviceIds.size} device(s).`);
  } catch (error) {
    setStatus(`Configuration reset failed. ${error.message}`, true);
  }
}

function hasDeviceThresholdOverride(deviceId) {
  const override = getProjectThresholdOverrides(state.configProjectName)?.[String(deviceId || "")];
  return Boolean(override && typeof override === "object" && Object.keys(override).length);
}

function renderTransformerMappingControls() {
  renderConfigFilteredControls();
  renderTransformerMappingList();
}

function renderTransformerDeviceOptions() {
  const selectMarkup = '<option value="">Select device</option>';
  const previousHtValue = transformerHtDeviceSelect.value;
  const previousLvValue = transformerLvDeviceSelect.value;
  const filteredDevices = getFilteredConfigDevices();
  transformerHtDeviceSelect.innerHTML = selectMarkup;
  transformerLvDeviceSelect.innerHTML = selectMarkup;

  filteredDevices.forEach((device) => {
    const displayName = getPreferredDeviceLabel(device, { projectName: state.configProjectName });
    const labelText = `${displayName} (${device.devid}) | ${getDeviceSite(device)}`;
    const htOption = document.createElement("option");
    htOption.value = device.devid;
    htOption.textContent = labelText;
    transformerHtDeviceSelect.appendChild(htOption);

    const lvOption = document.createElement("option");
    lvOption.value = device.devid;
    lvOption.textContent = labelText;
    transformerLvDeviceSelect.appendChild(lvOption);
  });

  if (filteredDevices.some((device) => device.devid === previousHtValue)) {
    transformerHtDeviceSelect.value = previousHtValue;
  }
  if (filteredDevices.some((device) => device.devid === previousLvValue)) {
    transformerLvDeviceSelect.value = previousLvValue;
  }
  document.querySelectorAll(".mapping-device-search").forEach(filterMappingDeviceOptions);
}

function filterMappingDeviceOptions(input) {
  const select = document.getElementById(input.dataset.select);
  if (!select) return;
  const query = input.value.trim().toLowerCase();
  for (const option of select.options) option.hidden = Boolean(option.value && !option.textContent.toLowerCase().includes(query));
}

function renderTransformerMappingList() {
  renderSensorMappings();
  transformerMappingList.innerHTML = "";
  const mappings = getProjectTransformerMappings(state.configProjectName);
  if (!mappings.length) {
    transformerMappingList.innerHTML = '<div class="config-empty">No transformer mappings configured for this project.</div>';
    return;
  }

  mappings.forEach((mapping) => {
    const row = document.createElement("div");
    row.className = "mapping-row";

    const text = document.createElement("div");
    const htLabel = getDeviceDisplayName(mapping.htDeviceId);
    const lvLabel = getDeviceDisplayName(mapping.lvDeviceId);
    text.innerHTML = `
      <div class="config-device-name">${escapeHtml(mapping.label || `${htLabel} -> ${lvLabel}`)}</div>
      <div class="config-device-subtext">HT: ${escapeHtml(htLabel)} | LV: ${escapeHtml(lvLabel)} | Rating: ${escapeHtml(mapping.ratedKva == null ? "Not set" : `${mapping.ratedKva} kVA`)}</div>
    `;

    const removeButton = document.createElement("button");
    removeButton.type = "button";
    removeButton.className = "secondary-button";
    removeButton.textContent = "Remove";
    removeButton.addEventListener("click", async () => {
      const projectMappings = getProjectTransformerMappings(state.configProjectName);
      state.transformerMappingsByProject[state.configProjectName] = projectMappings.filter(
        (item) =>
          !(
            item.projectName === mapping.projectName &&
            item.htDeviceId === mapping.htDeviceId &&
            item.lvDeviceId === mapping.lvDeviceId
          )
      );
      try {
        await saveTransformerMappings();
        renderTransformerMappingList();
      } catch (error) {
        setStatus(`Transformer mapping removal failed. ${error.message}`, true);
      }
    });

    row.appendChild(text);
    row.appendChild(removeButton);
    transformerMappingList.appendChild(row);
  });
}

function renderSensorMappings() {
  const devices = Array.isArray(state.configDevices) ? state.configDevices : [];
  for (const select of [sensorHvtSelect, sensorTemperatureSelect, sensorPressureSelect]) {
    const previous = select.value;
    select.replaceChildren(new Option(select === sensorHvtSelect ? "Select HVT" : "None", ""));
    devices.forEach((device) => select.add(new Option(`${getPreferredDeviceLabel(device, { projectName: state.configProjectName })} (${device.devid})`, device.devid)));
    if (devices.some((device) => String(device.devid) === previous)) select.value = previous;
  }
  document.querySelectorAll(".mapping-device-search").forEach(filterMappingDeviceOptions);
  sensorMappingList.replaceChildren();
  const mappings = state.transformerSensorMappingsByProject[state.configProjectName] || [];
  if (!mappings.length) {
    sensorMappingList.textContent = "No sensor mappings configured for this project.";
    return;
  }
  const label = (id) => {
    const device = devices.find((entry) => String(entry.devid) === String(id));
    return device ? `${getPreferredDeviceLabel(device, { projectName: state.configProjectName })} (${id})` : id || "None";
  };
  mappings.forEach((mapping) => {
    const row = document.createElement("div");
    row.className = "mapping-row";
    const info = document.createElement("div");
    info.textContent = `${label(mapping.deviceId)} | Temperature: ${label(mapping.temperatureDeviceId)} | Pressure: ${label(mapping.pressureDeviceId)}`;
    const remove = document.createElement("button");
    remove.type = "button"; remove.className = "secondary-button"; remove.textContent = "Remove";
    remove.addEventListener("click", () => persistSensorMappings(mappings.filter((item) => item.deviceId !== mapping.deviceId)));
    row.append(info, remove);
    sensorMappingList.appendChild(row);
  });
}

async function persistSensorMappings(mappings) {
  try {
    const project = state.configProjectName;
    if (!project) throw new Error("Select a project first.");
    const payload = await requestJson(buildAppApiPath("projects", project, "transformer-sensors"), { method: "PUT", body: { mappings } });
    applyProjectConfigurationPayload(project, payload);
    renderSensorMappings();
    setStatus("Sensor mappings saved.");
  } catch (error) {
    setStatus(`Sensor mapping save failed. ${error.message}`, true);
  }
}

function saveSensorMapping() {
  const deviceId = sensorHvtSelect.value;
  const temperatureDeviceId = sensorTemperatureSelect.value;
  const pressureDeviceId = sensorPressureSelect.value;
  if (!deviceId || (!temperatureDeviceId && !pressureDeviceId)) {
    setStatus("Select an HVT and at least one sensor source.", true);
    return;
  }
  const mappings = state.transformerSensorMappingsByProject[state.configProjectName] || [];
  void persistSensorMappings([...mappings.filter((item) => item.deviceId !== deviceId), { deviceId, temperatureDeviceId, pressureDeviceId }]);
}

async function saveTransformerMapping() {
  const htDeviceId = String(transformerHtDeviceSelect.value || "").trim();
  const lvDeviceId = String(transformerLvDeviceSelect.value || "").trim();
  const ratingInput = document.getElementById("transformerRatedKva").value.trim();
  const ratedKva = ratingInput === "" ? null : Number(ratingInput);
  if (ratedKva !== null && (!Number.isFinite(ratedKva) || ratedKva <= 0)) {
    setStatus("Enter a positive transformer rating in kVA.", true);
    return;
  }
  if (!state.configProjectName) {
    setStatus("Select a project on the Configuration page before saving a transformer mapping.", true);
    return;
  }
  if (!htDeviceId || !lvDeviceId) {
    setStatus("Select both HT and LV devices for the transformer mapping.", true);
    return;
  }
  if (htDeviceId === lvDeviceId) {
    setStatus("HT and LV devices must be different.", true);
    return;
  }

  const nextMapping = {
    projectName: state.configProjectName,
    htDeviceId,
    lvDeviceId,
    ratedKva,
    label: `${getDeviceDisplayName(htDeviceId)} -> ${getDeviceDisplayName(lvDeviceId)}`,
  };
  const projectMappings = getProjectTransformerMappings(state.configProjectName);
  if (projectMappings.some((mapping) => mapping.lvDeviceId === lvDeviceId && mapping.htDeviceId !== htDeviceId)) {
    setStatus("This LV device is already mapped to another HT device. Remove that mapping first.", true);
    return;
  }
  state.transformerMappingsByProject[state.configProjectName] = projectMappings.filter(
    (mapping) =>
      !(
        mapping.projectName === state.configProjectName &&
        mapping.lvDeviceId === lvDeviceId
      )
  );
  state.transformerMappingsByProject[state.configProjectName].push(nextMapping);
  try {
    await saveTransformerMappings();
    renderTransformerMappingList();
    setStatus("Transformer mapping saved.");
  } catch (error) {
    setStatus(`Transformer mapping save failed. ${error.message}`, true);
  }
}

function getProjectTransformerMappings(projectName = state.projectName) {
  return state.transformerMappingsByProject?.[String(projectName || "")] || [];
}

function getTransformerMappingForDevice(deviceId, projectName = state.projectName) {
  const safeDeviceId = String(deviceId || "");
  const matches = getProjectTransformerMappings(projectName).filter(
    (mapping) => mapping.htDeviceId === safeDeviceId || mapping.lvDeviceId === safeDeviceId
  );
  return matches.length === 1 ? matches[0] : null;
}

function toggleCustomDateRange(show) {
  customDateRange.classList.toggle("hidden", !show);
}

function updateReportModeControls() {
  const isDataExport = state.selectedType === "data-export";
  dataExportResolutionField.classList.toggle("hidden", !isDataExport);
  generateReportButton.textContent = isDataExport ? "Load Export Data" : "Generate Report";
}

function logApi(message, extra = null) {
  if (!API_CONFIG.debugApi) {
    return;
  }
  if (extra === null) {
    console.log(`[API] ${message}`);
    return;
  }
  console.log(`[API] ${message}`, extra);
}

function buildApiPath(...segments) {
  const cleaned = segments
    .filter((segment) => segment !== null && segment !== undefined && segment !== "")
    .map((segment) => encodeURIComponent(String(segment)));
  return `/${encodeURIComponent(API_CONFIG.apiVersion)}/${cleaned.join("/")}`;
}

function buildUrl(path) {
  const base = API_CONFIG.baseUrl.replace(/\/$/, "");
  const safePath = path.startsWith("/") ? path : `/${path}`;
  return `${base}${safePath}`;
}

function buildAppApiPath(...segments) {
  const cleaned = segments
    .filter((segment) => segment !== null && segment !== undefined && segment !== "")
    .map((segment) => encodeURIComponent(String(segment)));
  return `/app-api/${cleaned.join("/")}`;
}

async function requestJson(url, options = {}) {
  const requestOptions = {
    method: options.method || "GET",
    headers: {
      Accept: "application/json",
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {}),
    },
  };

  if (options.body !== undefined) {
    requestOptions.body = JSON.stringify(options.body);
  }

  const response = await fetch(url, requestOptions);
  const bodyText = await response.text();
  if (!response.ok) {
    if (
      response.status === 401 &&
      String(url).startsWith("/app-api/") &&
      String(requestOptions.method).toUpperCase() !== "GET"
    ) {
      state.configurationAuthenticated = false;
      state.configurationUsername = "";
      state.activePage = "report";
      updateConfigurationAuthUi();
      renderActivePage();
      openConfigurationLogin("Your configuration session expired. Sign in again.");
    }
    const details = bodyText.trim();
    throw new Error(
      details
        ? `Request failed (${response.status}): ${details}`
        : `Request failed (${response.status})`
    );
  }

  if (!bodyText.trim()) {
    return [];
  }

  try {
    return JSON.parse(bodyText);
  } catch (_error) {
    throw new Error(`Response is not valid JSON (status ${response.status}).`);
  }
}

async function getJson(url, options = {}) {
  logApi(`GET ${url}`);
  const response = await fetchWithRetry(url, {
    headers: { Accept: "application/json" },
    signal: options.signal,
  }, { retries: options.retries ?? 2 });
  logApi(`RESPONSE ${response.status} ${url}`);

  if (response.status === 204) {
    return [];
  }

  const bodyText = await response.text();
  if (!response.ok) {
    const details = bodyText.trim();
    throw new Error(
      details
        ? `API request failed (${response.status}): ${details}`
        : `API request failed (${response.status})`
    );
  }

  if (!bodyText.trim()) {
    return [];
  }

  try {
    return JSON.parse(bodyText);
  } catch (_error) {
    throw new Error(`API response is not valid JSON (status ${response.status}).`);
  }
}

async function getText(url, acceptType = "application/xml", options = {}) {
  logApi(`GET ${url}`);
  const response = await fetchWithRetry(url, {
    headers: { Accept: acceptType },
    signal: options.signal,
  }, { retries: options.retries ?? 2 });
  logApi(`RESPONSE ${response.status} ${url}`);

  if (response.status === 204) {
    return "";
  }

  const bodyText = await response.text();
  if (!response.ok) {
    const details = bodyText.trim();
    throw new Error(
      details
        ? `API request failed (${response.status}): ${details}`
        : `API request failed (${response.status})`
    );
  }

  return bodyText;
}

async function loadProjects() {
  setStatus("Loading projects...");

  try {
    const url = buildUrl(buildApiPath("projects"));
    const payload = await getJson(url);
    state.projects = normalizeProjects(payload);
    if (!state.projects.length) {
      throw new Error("Projects API returned no usable records.");
    }

    const linkedProject = findProjectByReference(REPORT_LINK_REQUEST?.project);
    if (linkedProject) {
      state.projectName = linkedProject.pname;
    }

    renderProjectOptions();
    const exists = state.projects.some((project) => project.pname === state.projectName);
    if (!state.projectName || !exists) {
      state.projectName = state.projects[0].pname;
      projectSelect.value = state.projectName;
    }
    const configExists = state.projects.some((project) => project.pname === state.configProjectName);
    if (!state.configProjectName || !configExists) {
      state.configProjectName = state.projectName;
      configProjectSelect.value = state.configProjectName;
    }

    await loadDevices();
    await loadConfigDevices();
    setStatus(`Projects loaded. Selected project: ${getProjectDisplayName(state.projectName)}`);
  } catch (error) {
    state.projects = [];
    state.devices = [];
    state.configDevices = [];
    state.reportLinks = [];
    state.selectedDeviceIds.clear();
    state.configSelectedDeviceIds.clear();
    state.projectName = "";
    state.configProjectName = "";
    renderProjectOptions();
    renderDeviceOptions();
    renderConfigPage();
    renderDeviceTables([]);
    setStatus(`Projects API unavailable. ${error.message}`, true);
  }
}

function parseShortReportLinkSlug(pathname) {
  const match = String(pathname || "").match(/^\/r\/([^/]+)\/?$/);
  return match ? decodeURIComponent(match[1]) : "";
}

async function resolveShortReportLinkRequest(pathname) {
  const slug = parseShortReportLinkSlug(pathname);
  if (!slug) {
    return null;
  }
  const link = normalizeReportLinkRecord(
    await requestJson(buildAppApiPath("report-links", slug))
  );
  return {
    project: link.projectName,
    group: link.groupId,
    groupType: link.groupType,
    invalidGroupType: false,
    side: link.side,
    rawSide: link.side,
    range: link.range,
    startDate: link.startDate,
    endDate: link.endDate,
    type: link.reportType,
    autorun: link.autorun,
  };
}

function parseReportLinkRequest(search) {
  const params = new URLSearchParams(String(search || ""));
  const group = String(params.get("group") || "").trim();
  if (!group) {
    return null;
  }

  const rawGroupType = String(params.get("groupType") || params.get("group-type") || "")
    .trim()
    .toLowerCase();
  let groupType = "";
  if (["substation", "ss"].includes(rawGroupType)) {
    groupType = "substation";
  } else if (["main-intake", "main_intake", "mainintake", "intake"].includes(rawGroupType)) {
    groupType = "main-intake";
  } else if (rawGroupType === "custom") {
    groupType = "custom";
  }

  const autorunValue = String(params.get("autorun") || "").trim().toLowerCase();
  return {
    project: String(params.get("project") || "").trim(),
    group,
    groupType,
    invalidGroupType: Boolean(rawGroupType && !groupType),
    side: groupType === "custom" ? "ALL" : normalizeElectricalSide(params.get("side")),
    rawSide: String(params.get("side") || "").trim(),
    range: String(params.get("range") || "").trim().toLowerCase(),
    startDate: String(params.get("startDate") || params.get("start") || "").trim(),
    endDate: String(params.get("endDate") || params.get("end") || "").trim(),
    type: String(params.get("type") || "").trim().toLowerCase(),
    autorun: ["1", "true", "yes"].includes(autorunValue),
  };
}

function findProjectByReference(projectReference) {
  const reference = String(projectReference || "").trim().toLowerCase();
  if (!reference) {
    return null;
  }
  return (
    state.projects.find(
      (project) =>
        String(project?.pname || "").trim().toLowerCase() === reference ||
        String(project?.name || "").trim().toLowerCase() === reference
    ) || null
  );
}

function findReportLinkGroups(request) {
  const reference = String(request?.group || "").trim().toLowerCase();
  const candidates = [];
  if (!request?.groupType || request.groupType === "substation") {
    getProjectSubstations(state.projectName).forEach((group) => {
      candidates.push({ ...group, groupType: "substation" });
    });
  }
  if (!request?.groupType || request.groupType === "main-intake") {
    getProjectMainIntakes(state.projectName).forEach((group) => {
      candidates.push({ ...group, groupType: "main-intake" });
    });
  }
  if (request?.groupType === "custom") {
    (customReportGroupsByProject[state.projectName] || []).forEach((group) => candidates.push({ ...group, groupType: "custom" }));
  }
  return candidates.filter(
    (group) =>
      String(group?.id || "").trim().toLowerCase() === reference ||
      String(group?.name || "").trim().toLowerCase() === reference
  );
}

async function applyReportLinkRequest(request) {
  if (!request) {
    return;
  }
  if (request.invalidGroupType) {
    setStatus('Report link groupType must be "substation", "main-intake", or "custom".', true);
    return;
  }
  if (request.project && !findProjectByReference(request.project)) {
    setStatus(`Report link project "${request.project}" was not found.`, true);
    return;
  }
  if (!request.side) {
    setStatus(
      request.rawSide
        ? `Report link side "${request.rawSide}" is invalid. Use HT or LV.`
        : "Report link is missing the required HT or LV side.",
      true
    );
    return;
  }

  const matchingGroups = findReportLinkGroups(request);
  if (!matchingGroups.length) {
    setStatus(`Report link group "${request.group}" was not found in the selected project.`, true);
    return;
  }
  if (matchingGroups.length > 1) {
    setStatus(
      `Report link group "${request.group}" is ambiguous. Add groupType=substation or groupType=main-intake.`,
      true
    );
    return;
  }

  const group = matchingGroups[0];
  state.reportGroupFilter = group.groupType === "custom" ? "all" : group.groupType;
  reportGroupFilterSelect.value = state.reportGroupFilter;
  state.reportSideFilter = group.groupType === "custom" ? "all" : request.side;
  reportSideFilterSelect.value = state.reportSideFilter;
  state.reportDeviceTypeFilter = "all";
  const assignments =
    group.groupType === "main-intake"
      ? getProjectMainIntakeAssignments(state.projectName)
      : getProjectDeviceAssignments(state.projectName);
  const assignmentGroupKey = group.groupType === "main-intake" ? "mainIntakeId" : "substationId";
  const matchingDeviceIds = state.devices
    .filter((device) => {
      if (group.groupType === "custom") return group.deviceIds.includes(String(device?.devid || ""));
      const assignment = assignments[String(device?.devid || "")];
      return (
        getReportDeviceGroupType(
          device?.devid,
          getProjectDeviceAssignments(state.projectName),
          getProjectMainIntakeAssignments(state.projectName)
        ) === group.groupType &&
        String(assignment?.[assignmentGroupKey] || "") === String(group.id || "") &&
        normalizeElectricalSide(assignment?.side) === request.side
      );
    })
    .map((device) => String(device.devid));

  if (!matchingDeviceIds.length) {
    setStatus(
      `No ${request.side} devices are assigned to ${group.name || request.group}.`,
      true
    );
    return;
  }

  const allowedRanges = new Set([
    "today",
    "yesterday",
    "thismonth",
    "lastmonth",
    "last7",
    "last30",
    "last6",
    "last365",
    "lastyear",
    "custom",
  ]);
  if (request.range) {
    if (!allowedRanges.has(request.range)) {
      setStatus(`Report link range "${request.range}" is invalid.`, true);
      return;
    }
    state.selectedTimeRange = request.range;
    timeRangeSelect.value = request.range;
    toggleCustomDateRange(request.range === "custom");
  }
  if (request.range === "custom") {
    customStartDate.value = request.startDate;
    customEndDate.value = request.endDate;
    if (!request.startDate || !request.endDate) {
      setStatus("Custom report links require both startDate and endDate.", true);
      return;
    }
  }
  if (request.type) {
    if (!["histvalues", "hist-events"].includes(request.type)) {
      setStatus(`Report link type "${request.type}" is invalid.`, true);
      return;
    }
    state.selectedType = request.type;
    typeSelect.value = request.type;
  }

  state.selectedDeviceIds = new Set(matchingDeviceIds);
  renderDeviceOptions();
  setStatus(
    `Loaded ${matchingDeviceIds.length} ${request.side} device(s) from ${group.name || request.group}.`
  );

  if (request.autorun) {
    await onGenerateReport();
  }
}

function normalizeProjects(payload) {
  const list = Array.isArray(payload)
    ? payload
    : payload?.project || payload?.projects || payload?.data || payload?.items || [];

  return list
    .map((item) => {
      if (typeof item === "string" || typeof item === "number") {
        return { pname: String(item), name: String(item) };
      }
      const pname =
        item?.pname ??
        item?.name ??
        item?.projectName ??
        item?.projectId ??
        item?.id ??
        item?.value;
      const name = item?.name ?? item?.projectName ?? item?.label ?? item?.description ?? pname;
      return pname ? { pname: String(pname), name: String(name) } : null;
    })
    .filter(Boolean);
}

function normalizeVoltageClass(value) {
  const text = String(value || "").trim().toLowerCase();
  if (text === "33kv" || text === "33 kv" || text === "33") {
    return "33kV";
  }
  if (text === "11kv" || text === "11 kv" || text === "11") {
    return "11kV";
  }
  if (text === "400v" || text === "400 v" || text === "400") {
    return "400V";
  }
  return DEFAULT_VOLTAGE_CLASS;
}

function inferVoltageClassFromText(value) {
  const text = String(value || "").toLowerCase();
  if (!text) {
    return "";
  }
  if (/(^|[^0-9])33\s*k?v([^0-9]|$)/i.test(text)) {
    return "33kV";
  }
  if (/(^|[^0-9])11\s*k?v([^0-9]|$)/i.test(text)) {
    return "11kV";
  }
  if (/(^|[^0-9])400\s*v([^0-9]|$)/i.test(text)) {
    return "400V";
  }
  return "";
}

function inferVoltageClassForDevice(deviceLike) {
  if (!deviceLike || typeof deviceLike !== "object") {
    return DEFAULT_VOLTAGE_CLASS;
  }
  const explicitCandidates = [
    deviceLike.voltageClass,
    deviceLike.voltage_level,
    deviceLike.voltageLevel,
    deviceLike.vclass,
    deviceLike.vClass,
  ];
  const hasExplicitCandidate = explicitCandidates.some((value) => String(value || "").trim());
  const explicit = normalizeVoltageClass(
    explicitCandidates.find((value) => String(value || "").trim())
  );
  if (hasExplicitCandidate) {
    return explicit;
  }

  const candidates = [
    deviceLike.name,
    deviceLike.deviceName,
    deviceLike.label,
    deviceLike.description,
    deviceLike.devid,
    deviceLike.deviceId,
    deviceLike.deviceID,
    deviceLike.id,
  ];
  for (const candidate of candidates) {
    const inferred = inferVoltageClassFromText(candidate);
    if (inferred) {
      return inferred;
    }
  }
  return DEFAULT_VOLTAGE_CLASS;
}

function getDeviceVoltageClass(deviceId) {
  const idText = String(deviceId || "");
  const match = state.devices.find((device) => String(device?.devid || "") === idText);
  return normalizeVoltageClass(match?.voltageClass);
}

function getVoltageToleranceForClass(voltageClass) {
  const normalizedClass = normalizeVoltageClass(voltageClass);
  return VOLTAGE_CLASS_TOLERANCES[normalizedClass] || VOLTAGE_CLASS_TOLERANCES[DEFAULT_VOLTAGE_CLASS];
}

function getNominalVoltageForDevice(deviceId) {
  const voltageClass = normalizeVoltageClass(getDeviceVoltageClass(deviceId));
  return VOLTAGE_CLASS_NOMINALS[voltageClass] || VOLTAGE_CLASS_NOMINALS[DEFAULT_VOLTAGE_CLASS];
}

function getVoltageClassLegendRows() {
  return VOLTAGE_CLASS_VALUES.map((voltageClass) => ({
    metric: `Voltage (${voltageClass} class)`,
    requirement: "All phase Min/Max values must stay within tolerance.",
    tolerance: getToleranceRangeForVoltageClass(voltageClass, { includeUnits: true }),
  }));
}

function cloneDeviceList(devices) {
  return (Array.isArray(devices) ? devices : []).map((device) => ({ ...device }));
}

async function fetchProjectDevices(projectName) {
  if (!projectName) {
    return [];
  }
  const url = buildUrl(buildApiPath("projects", projectName, "devices"));
  const payload = await getJson(url);
  return normalizeDevices(payload);
}

function renderProjectOptions() {
  projectSelect.innerHTML = "";
  configProjectSelect.innerHTML = "";

  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Select project";
  projectSelect.appendChild(placeholder);
  configProjectSelect.appendChild(placeholder.cloneNode(true));

  state.projects.forEach((project) => {
    const option = document.createElement("option");
    option.value = project.pname;
    option.textContent = project.name;
    projectSelect.appendChild(option);

    const configOption = document.createElement("option");
    configOption.value = project.pname;
    configOption.textContent = project.name;
    configProjectSelect.appendChild(configOption);
  });

  projectSelect.value = state.projectName || "";
  configProjectSelect.value = state.configProjectName || "";
}

async function loadDevices() {
  state.projectName = projectSelect.value;
  state.selectedDeviceIds.clear();
  state.reportDeviceSearch = "";
  deviceSearchInput.value = "";
  updateDeviceSummary();

  if (!state.projectName) {
    state.devices = [];
    renderDeviceOptions();
    setStatus("Select a project to load devices.", true);
    return;
  }

  setStatus("Loading devices...");
  try {
    let mappingWarning = "";
    try {
      await fetchProjectSubstationConfig(state.projectName, { force: true });
    } catch (error) {
      delete state.substationMappingsByProject[state.projectName];
      mappingWarning = ` | App metadata DB unavailable: ${error.message}`;
    }
    const devices = await fetchProjectDevices(state.projectName);
    await migrateLegacyBrowserConfiguration(state.projectName, devices);
    state.devices = applyProjectSubstationMappings(devices, state.projectName);
    renderDeviceOptions();
    setStatus(`Loaded devices: ${state.devices.length}${mappingWarning}`);
  } catch (error) {
    state.devices = [];
    renderDeviceOptions();
    setStatus(`Devices request failed for "${state.projectName}". ${error.message}`, true);
  }
}

async function loadConfigDevices() {
  state.configProjectName = configProjectSelect.value;
  state.configSelectedDeviceIds.clear();

  if (!state.configProjectName) {
    state.configDevices = [];
    state.reportLinks = [];
    renderConfigPage();
    return;
  }

  try {
    let mappingWarning = "";
    try {
      await fetchProjectSubstationConfig(state.configProjectName, { force: true });
    } catch (error) {
      delete state.substationMappingsByProject[state.configProjectName];
      mappingWarning = ` App metadata DB unavailable: ${error.message}`;
    }
    try {
      await loadReportLinks(state.configProjectName);
    } catch (error) {
      state.reportLinks = [];
      mappingWarning += ` Report links unavailable: ${error.message}`;
    }
    const devices = await fetchProjectDevices(state.configProjectName);
    await migrateLegacyBrowserConfiguration(state.configProjectName, devices);
    state.configDevices = applyProjectSubstationMappings(devices, state.configProjectName);
    renderConfigPage();
    if (mappingWarning) {
      setStatus(mappingWarning.trim(), true);
    }
  } catch (error) {
    state.configDevices = [];
    renderConfigPage();
    setStatus(`Configuration devices request failed for "${state.configProjectName}". ${error.message}`, true);
  }
}

function normalizeDevices(payload) {
  const list = Array.isArray(payload)
    ? payload
    : payload?.device || payload?.devices || payload?.data || payload?.items || [];

  return list
    .map((item) => {
      if (typeof item === "string" || typeof item === "number") {
        const text = String(item);
        return {
          devid: text,
          name: text,
          voltageClass: normalizeVoltageClass(inferVoltageClassFromText(text)),
          site: "Unassigned",
        };
      }
      const devid =
        item?.devid ??
        item?.deviceId ??
        item?.deviceID ??
        item?.id ??
        item?.value;
      const name = item?.name ?? item?.deviceName ?? item?.label ?? item?.description ?? devid;
      return devid
        ? {
            devid: String(devid),
            name: String(name),
            voltageClass: inferVoltageClassForDevice(item),
            site: "Unassigned",
          }
        : null;
    })
    .filter(Boolean);
}

function renderDeviceOptions({ reuseIndex = false } = {}) {
  if (!reuseIndex) {
    const types = [...new Set(state.devices.map(getReportDeviceNameType).filter(Boolean))].sort();
    reportDeviceTypeFilterSelect.replaceChildren(new Option("All Categories", "all"));
    types.forEach((type) => reportDeviceTypeFilterSelect.add(new Option(type, type)));
    if (state.reportDeviceTypeFilter !== "all" && !types.includes(state.reportDeviceTypeFilter)) state.reportDeviceTypeFilter = "all";
    reportDeviceTypeFilterSelect.value = state.reportDeviceTypeFilter;
    state.reportDeviceOptionEntries = getReportFilteredDevices().map((device) => {
      const preferredLabel = getPreferredDeviceLabel(device, { projectName: state.projectName });
      const groupLabel = getReportDeviceGroupLabel(device.devid);
      return {
        device,
        label: `${preferredLabel} (${device.devid}) | ${groupLabel}`,
        searchText: `${preferredLabel} ${device.name || ""} ${device.devid} ${groupLabel}`.toLowerCase(),
      };
    });
  }
  const query = state.reportDeviceSearch.trim().toLowerCase();
  state.reportDeviceMatches = query
    ? state.reportDeviceOptionEntries.filter((entry) => entry.searchText.includes(query))
    : state.reportDeviceOptionEntries;
  state.reportDeviceRenderedCount = 0;
  const fragment = document.createDocumentFragment();
  updateDeviceSummary();

  if (state.reportDeviceMatches.length) {
    const selectAllLabel = document.createElement("label");
    selectAllLabel.className = "device-option select-all-option";

    const selectAllCheckbox = document.createElement("input");
    selectAllCheckbox.type = "checkbox";
    selectAllCheckbox.id = "selectAllDevicesCheckbox";
    selectAllCheckbox.setAttribute("aria-label", "Select all matching devices");
    selectAllCheckbox.addEventListener("change", (event) => {
      setAllDevicesSelected(Boolean(event.target.checked));
    });

    const selectAllText = document.createElement("span");
    selectAllText.textContent = "Select all matching";

    selectAllLabel.appendChild(selectAllCheckbox);
    selectAllLabel.appendChild(selectAllText);
    fragment.appendChild(selectAllLabel);
  }

  if (!state.reportDeviceMatches.length) {
    const emptyMessage = document.createElement("div");
    emptyMessage.className = "device-options-empty";
    emptyMessage.textContent = state.reportDeviceSearch.trim()
      ? "No devices match this search."
      : "No devices match this group filter.";
    fragment.appendChild(emptyMessage);
  }

  deviceOptions.replaceChildren(fragment);
  deviceOptions.scrollTop = 0;
  appendNextReportDeviceOptions();
  updateSelectAllDeviceCheckboxState();
}

function appendNextReportDeviceOptions() {
  const start = state.reportDeviceRenderedCount;
  if (start >= state.reportDeviceMatches.length) return;
  deviceOptions.querySelector(".device-options-count")?.remove();
  const fragment = document.createDocumentFragment();
  const nextEntries = state.reportDeviceMatches.slice(start, start + REPORT_DEVICE_OPTION_BATCH_SIZE);
  nextEntries.forEach(({ device, label: deviceLabel }) => {
    const label = document.createElement("label");
    label.className = "device-option";

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.value = device.devid;
    checkbox.dataset.deviceCheckbox = "true";
    checkbox.setAttribute("aria-label", device.name);
    checkbox.checked = state.selectedDeviceIds.has(device.devid);
    checkbox.addEventListener("change", (event) => {
      if (event.target.checked) {
        state.selectedDeviceIds.add(device.devid);
      } else {
        state.selectedDeviceIds.delete(device.devid);
      }
      updateDeviceSummary();
      updateSelectAllDeviceCheckboxState();
    });

    const text = document.createElement("span");
    text.textContent = deviceLabel;

    label.appendChild(checkbox);
    label.appendChild(text);
    fragment.appendChild(label);
  });
  state.reportDeviceRenderedCount += nextEntries.length;
  if (state.reportDeviceRenderedCount < state.reportDeviceMatches.length) {
    const count = document.createElement("div");
    count.className = "device-options-count";
    count.textContent = `Showing ${state.reportDeviceRenderedCount} of ${state.reportDeviceMatches.length}. Scroll for more.`;
    fragment.appendChild(count);
  }
  deviceOptions.appendChild(fragment);
}

function updateDeviceSummary() {
  const count = state.selectedDeviceIds.size;
  deviceDropdownButton.textContent = count ? `${count} device(s) selected` : "Select device(s)";
}

function getReportFilteredDevices() {
  const substationAssignments = getProjectDeviceAssignments(state.projectName);
  const mainIntakeAssignments = getProjectMainIntakeAssignments(state.projectName);
  const grouped = filterReportDevicesByGroupType(
    state.devices,
    state.reportGroupFilter,
    substationAssignments,
    mainIntakeAssignments
  );
  return filterReportDevicesBySide(grouped, state.reportSideFilter, substationAssignments, mainIntakeAssignments)
    .filter((device) => state.reportDeviceTypeFilter === "all" || getReportDeviceNameType(device) === state.reportDeviceTypeFilter);
}

function pruneSelectedReportDevicesToFilter() {
  const visibleIds = new Set(getReportFilteredDevices().map((device) => String(device.devid)));
  state.selectedDeviceIds = new Set(
    [...state.selectedDeviceIds].filter((deviceId) => visibleIds.has(String(deviceId)))
  );
}

function getReportDeviceGroupLabel(deviceId) {
  const groupType = getReportDeviceGroupType(
    deviceId,
    getProjectDeviceAssignments(state.projectName),
    getProjectMainIntakeAssignments(state.projectName)
  );
  if (state.reportGroupFilter === "main-intake" ||
      (state.reportGroupFilter !== "substation" && groupType === "main-intake")) {
    const name = getProjectAssignedMainIntake(state.projectName, deviceId);
    const side = getProjectAssignedMainIntakeSide(state.projectName, deviceId);
    return `Main Intake: ${name}${side ? ` | ${side}` : ""}`;
  }
  if (state.reportGroupFilter === "substation" || groupType === "substation") {
    const name = getProjectAssignedSubstation(state.projectName, deviceId);
    const side = getProjectAssignedSubstationSide(state.projectName, deviceId);
    return `Substation: ${name}${side ? ` | ${side}` : ""}`;
  }
  return "Unassigned";
}

function setAllDevicesSelected(shouldSelect) {
  const filteredDevices = state.reportDeviceMatches.map((entry) => entry.device);
  if (shouldSelect) {
    filteredDevices.forEach((device) => state.selectedDeviceIds.add(device.devid));
  } else {
    filteredDevices.forEach((device) => state.selectedDeviceIds.delete(device.devid));
  }

  deviceOptions.querySelectorAll('input[data-device-checkbox="true"]').forEach((checkbox) => {
    checkbox.checked = shouldSelect;
  });
  updateDeviceSummary();
  updateSelectAllDeviceCheckboxState();
}

function updateSelectAllDeviceCheckboxState() {
  const selectAllCheckbox = document.getElementById("selectAllDevicesCheckbox");
  if (!selectAllCheckbox) {
    return;
  }

  const total = state.reportDeviceMatches.length;
  const selected = state.reportDeviceMatches
    .filter((entry) => state.selectedDeviceIds.has(entry.device.devid)).length;
  selectAllCheckbox.checked = total > 0 && selected === total;
  selectAllCheckbox.indeterminate = selected > 0 && selected < total;
}

async function onGenerateReport() {
  state.projectName = projectSelect.value;
  if (!state.projectName) {
    setStatus("Select a project before generating a report.", true);
    return;
  }

  if (!state.selectedDeviceIds.size) {
    setStatus("Select at least one device before generating a report.", true);
    return;
  }

  if (state.selectedTimeRange === "custom") {
    if (!customStartDate.value || !customEndDate.value) {
      setStatus("Select both start and end date for custom range.", true);
      return;
    }
    if (customStartDate.value > customEndDate.value) {
      setStatus("Invalid custom range. End date must be after start date.", true);
      return;
    }
  }

  state.billingAbortController?.abort();
  state.billingAbortController = null;
  state.billingLoadStatus = "idle";
  if (state.selectedType === "data-export") {
    await generateHistoricalDataExport();
    return;
  }

  state.reportAbortController?.abort();
  const reportAbortController = new AbortController();
  state.reportAbortController = reportAbortController;
  state.reportSession = null;
  state.analyticsYearPq = null;
  state.analyticsScopeKey = "all";
  state.analyticsDeviceId = "";
  state.latestBillingSummary = null;
  state.latestBillingRows = [];
  state.latestBillingReadings = [];
  state.billingDataTimebase = null;
  state.billingDataError = "";
  state.analyticsComparisonCache.clear();
  state.analyticsTrendCache.clear();
  resetAnalyticsComparisonPeriods();
  renderResultWorkspace();
  beginReportProgress();
  setReportLoadingState(true);
  setStatus("Generating report...");
  try {
    const filters = {
      type: state.selectedType,
      range: state.selectedTimeRange,
      startDate: customStartDate.value,
      endDate: customEndDate.value,
      signal: reportAbortController.signal,
    };
    const billingWindow = buildTimeWindowQuery({ ...filters, malaysiaDaily: true });
    const billingTimebase = selectBillingTimebase(estimateSelectedRangeDays(filters.range, filters.startDate, filters.endDate));

    const selectedDeviceIds = [...state.selectedDeviceIds];
    const includesPowerQualityStage = filters.type !== "hist-events";
    const sensorPlan = includesPowerQualityStage
      ? planTransformerSensorMappings(state.transformerSensorMappingsByProject[state.projectName], selectedDeviceIds) : { mappings: [], ambiguous: [] };
    const sensorIds = [...new Set(sensorPlan.mappings.map((mapping) => mapping.sensorId))];
    const mappings = getProjectTransformerMappings(state.projectName);
    const supportingLvIds = includesPowerQualityStage ? mappings.filter((mapping) => selectedDeviceIds.includes(mapping.htDeviceId)).map((mapping) => mapping.lvDeviceId) : [];
    const supportingHtIds = includesPowerQualityStage ? mappings.filter((mapping) => selectedDeviceIds.includes(mapping.lvDeviceId)).map((mapping) => mapping.htDeviceId) : [];
    const supportingTransformerIds = [...new Set([...supportingLvIds, ...supportingHtIds])].filter((id) => !selectedDeviceIds.includes(id));
    const supportingSensorIds = [...new Set([...sensorIds, ...supportingTransformerIds])].filter((id) => !selectedDeviceIds.includes(id));
    let sensorFetchWarning = "";
    let failedEventDevices = [];
    const readings = await fetchReportRows(state.projectName, selectedDeviceIds, {
      ...filters,
      malaysiaDaily: true,
      onEventFailures: (failures) => { failedEventDevices = failures; },
      onProgress: createReportFetchProgressHandler({
        start: 3,
        end: includesPowerQualityStage ? 70 : 94,
        label: filters.type === "hist-events" ? "Loading event history" : "Loading meter readings",
        discoveryExpected: filters.type !== "hist-events",
      }),
    });
    let nominalApiUrls = [...state.latestApiUrls];
    if (supportingSensorIds.length) {
      try {
        const sensorReadings = await fetchReportRows(state.projectName, supportingSensorIds, {
          ...filters, malaysiaDaily: true,
        });
        readings.push(...sensorReadings);
      } catch (error) {
        if (error?.name === "AbortError") throw error;
        sensorFetchWarning = ` | Supporting device data unavailable: ${supportingSensorIds.map(getDeviceDisplayName).join(", ")}`;
        console.warn("Transformer sensor fetch failed:", error);
      }
      nominalApiUrls = [...nominalApiUrls, ...state.latestApiUrls];
    }
    let powerQualityRows = [];
    let powerQualityFetchError = null;

    if (filters.type !== "hist-events") {
      try {
        const powerQualityReadings = await fetchReportRows(
          state.projectName,
          selectedDeviceIds,
          {
            ...filters,
            type: "hist-events",
            malaysiaDaily: true,
            onEventFailures: (failures) => { failedEventDevices = failures; },
            onProgress: createReportFetchProgressHandler({
              start: 70,
              end: 94,
              label: "Loading power-quality events",
              discoveryExpected: false,
            }),
          }
        );
        const powerQualityApiUrls = [...state.latestApiUrls];
        state.latestApiUrls = [...nominalApiUrls, ...powerQualityApiUrls];
        powerQualityRows = buildPowerQualityReportRows(powerQualityReadings);
      } catch (error) {
        if (error?.name === "AbortError") throw error;
        const powerQualityApiUrls = [...state.latestApiUrls];
        state.latestApiUrls = [...nominalApiUrls, ...powerQualityApiUrls];
        powerQualityFetchError = error;
        console.warn("Power quality event fetch failed:", error);
      }
    } else {
      state.latestApiUrls = nominalApiUrls;
    }

    updateReportProgress(96, "Building report", "Calculating compliance and formatting tables");
    if (filters.type !== "hist-events") readings.push(...buildTransformerLoadReadings(readings, selectedDeviceIds, mappings));
    const table = buildDeviceMetricsTable(readings, selectedDeviceIds);
    state.latestSupportingDeviceTables = filters.type === "hist-events" ? [] : buildDeviceMetricsTable(readings, supportingTransformerIds).deviceTables;
    if (sensorIds.length) {
      const sensorTables = buildDeviceMetricsTable(readings, sensorIds);
      mergeTransformerSensorRows(table.deviceTables, sensorTables.deviceTables, sensorPlan.mappings);
    }
    renderDeviceTables(table.deviceTables, table.columns, table.columnGroups);
    renderMainIntakeReportTable(filters.type === "hist-events" ? [] : null);
    renderPowerQualityReportTable(filters.type === "hist-events" ? [] : powerQualityRows);
    state.reportSession = {
      projectName: state.projectName,
      projectLabel: getProjectDisplayName(state.projectName),
      reportType: filters.type,
      range: filters.range,
      rangeLabel: getSelectedRangeLabel(),
      startDate: filters.startDate || "",
      endDate: filters.endDate || "",
      deviceIds: selectedDeviceIds,
      generatedAt: new Date().toISOString(),
      billingTimebase,
      billingWindow,
    };
    state.activeResultTab = "data";
    if (filters.type !== "hist-events") {
      applyEffectiveBillingTariffToInputs(state.projectName);
    }
    renderResultWorkspace();

    const sensorHint = sensorPlan.ambiguous.length
      ? ` | ${sensorPlan.ambiguous.length} ambiguous sensor mapping(s) skipped: ${sensorPlan.ambiguous.map((item) => `${getDeviceDisplayName(item.deviceId)} ${item.metric}`).join("; ")}`
      : "";
    const powerQualityHint =
      filters.type === "hist-events"
        ? failedEventDevices.length ? ` | Event requests failed: ${failedEventDevices.map(formatPqFailedDevice).join("; ")}` : ""
        : powerQualityFetchError
          ? ` | Power quality events unavailable${failedEventDevices.length ? `: ${failedEventDevices.map(formatPqFailedDevice).join("; ")}` : ""}`
          : state.latestPowerQualityRows.length
            ? ` | PQ Events: ${state.latestPowerQualityRows.length}${failedEventDevices.length ? ` | Incomplete; failed: ${failedEventDevices.map(formatPqFailedDevice).join("; ")}` : ""}`
            : failedEventDevices.length ? ` | PQ results incomplete; failed: ${failedEventDevices.map(formatPqFailedDevice).join("; ")}` : " | PQ Events: 0";
    setStatus(
      `Report generated. Devices: ${table.deviceCount} | Readings: ${table.readingCount}${powerQualityHint}${sensorHint}${sensorFetchWarning}`
    );
    completeReportProgress(
      `${table.deviceCount} device(s), ${table.readingCount} reading(s) processed`
    );
  } catch (error) {
    if (error?.name === "AbortError") {
      setStatus("Report generation cancelled.");
      failReportProgress("Report generation cancelled");
      return;
    }
    renderDeviceTables([]);
    renderMainIntakeReportTable([]);
    renderPowerQualityReportTable([]);
    state.reportSession = null;
    state.latestBillingSummary = null;
    state.latestBillingRows = [];
    state.latestBillingReadings = [];
    state.billingDataTimebase = null;
    state.billingDataError = "";
    renderResultWorkspace();
    setStatus(`Report request failed. ${error.message}`, true);
    failReportProgress("Report generation failed");
  } finally {
    setReportLoadingState(false);
    if (state.reportAbortController === reportAbortController) {
      state.reportAbortController = null;
    }
  }
}

async function generateHistoricalDataExport() {
  const deviceIds = [...state.selectedDeviceIds];
  state.reportAbortController?.abort();
  const reportAbortController = new AbortController();
  state.reportAbortController = reportAbortController;
  state.reportSession = null;
  state.latestBillingSummary = null;
  state.latestBillingRows = [];
  state.latestBillingReadings = [];
  state.billingDataTimebase = null;
  state.billingDataError = "";
  state.analyticsComparisonCache.clear();
  state.analyticsTrendCache.clear();
  resetAnalyticsComparisonPeriods();
  renderResultWorkspace();
  beginReportProgress();
  setReportLoadingState(true);
  setStatus("Loading historical export data...");

  try {
    const filters = {
      type: "histvalues",
      range: state.selectedTimeRange,
      startDate: customStartDate.value,
      endDate: customEndDate.value,
      timebase: resolveDataExportTimebase(),
      signal: reportAbortController.signal,
    };
    const { rows, unavailableDeviceIds, metadataFailedDeviceIds, failedRequestCount } = await fetchHistoricalDataExportRows(
      state.projectName, deviceIds, filters, {
        onDiscoveryProgress: ({ completed, total }) => {
          const percent = total ? 3 + Math.round((completed / total) * 9) : 3;
          updateReportProgress(percent, "Finding historical parameters", `${completed}/${total} devices`);
        },
        onProgress: ({ completed, total }) => {
          const percent = total ? 12 + Math.round((completed / total) * 82) : 12;
          updateReportProgress(percent, "Loading historical data", `${completed}/${total} parameter requests`);
        },
      }
    );
    const columns = [
      "Timestamp",
      "Device",
      "Device ID",
      "Value",
      "Type",
      "Type Name",
      "Value Name",
      "Unit",
      "Minimum",
      "Average",
      "Maximum",
    ];
    state.latestDeviceTables = [];
    state.latestDatasetColumns = columns;
    state.latestDatasetColumnGroups = [];
    renderDeviceTabs();
    renderTable(rows, columns, []);
    renderMainIntakeReportTable([]);
    renderPowerQualityReportTable([]);
    state.reportSession = {
      projectName: state.projectName,
      projectLabel: getProjectDisplayName(state.projectName),
      reportType: "data-export",
      range: state.selectedTimeRange,
      rangeLabel: getSelectedRangeLabel(),
      startDate: filters.startDate || "",
      endDate: filters.endDate || "",
      deviceIds,
      generatedAt: new Date().toISOString(),
      timebase: filters.timebase,
    };
    state.activeResultTab = "data";
    renderResultWorkspace();
    const incomplete = [
      unavailableDeviceIds.length ? `${unavailableDeviceIds.length} device(s) had no available historical parameters` : "",
      metadataFailedDeviceIds.length ? `${metadataFailedDeviceIds.length} device metadata request(s) failed` : "",
      failedRequestCount ? `${failedRequestCount} parameter request(s) failed` : "",
    ].filter(Boolean).join("; ");
    setStatus(`Historical export data loaded. Devices: ${deviceIds.length} | Rows: ${rows.length} | Resolution: ${formatTimebaseLabel(filters.timebase)}${incomplete ? ` | Incomplete: ${incomplete}` : ""}`);
    completeReportProgress(`${rows.length} historical value row(s) loaded`);
  } catch (error) {
    if (error?.name === "AbortError") {
      setStatus("Historical data export cancelled.");
      failReportProgress("Historical data export cancelled");
      return;
    }
    state.latestDeviceTables = [];
    renderTable([], []);
    renderMainIntakeReportTable([]);
    renderPowerQualityReportTable([]);
    state.reportSession = null;
    renderResultWorkspace();
    setStatus(`Historical data export failed. ${error.message}`, true);
    failReportProgress("Historical data export failed");
  } finally {
    setReportLoadingState(false);
    if (state.reportAbortController === reportAbortController) {
      state.reportAbortController = null;
    }
  }
}

function resolveDataExportTimebase() {
  const selected = Number(state.dataExportResolution);
  if ([900, 3600, 86400].includes(selected)) return selected;
  const estimatedDays = estimateSelectedRangeDays();
  if (estimatedDays <= 2) return 900;
  if (estimatedDays <= 45) return 3600;
  return 86400;
}

function estimateSelectedRangeDays(range = state.selectedTimeRange, startDate = customStartDate.value, endDate = customEndDate.value) {
  if (range === "custom" && startDate && endDate) {
    const start = new Date(`${startDate}T00:00:00Z`).getTime();
    const end = new Date(`${endDate}T00:00:00Z`).getTime();
    return Math.max(1, Math.round((end - start) / (24 * 60 * 60 * 1000)) + 1);
  }
  const knownDays = {
    today: 1,
    yesterday: 1,
    last7: 7,
    last30: 30,
    thismonth: 31,
    lastmonth: 31,
    last6: 184,
    last365: 365,
    lastyear: 365,
  };
  return knownDays[range] || 1;
}

function formatTimebaseLabel(timebase) {
  if (timebase === 900) return "15 minutes";
  if (timebase === 3600) return "hourly";
  return "daily";
}

async function fetchHistoricalDataExportRows(projectName, deviceIds, filters, options = {}) {
  state.latestApiUrls = [];
  const selectedDeviceIds = Array.from(new Set(deviceIds.map((id) => String(id || "").trim()).filter(Boolean)));
  const metadataFailedDeviceIds = [];
  const descriptionsByDevice = await fetchDeviceValueDescriptionsForDevices(projectName, selectedDeviceIds, {
    signal: filters.signal,
    onProgress: options.onDiscoveryProgress,
    onDeviceError: (deviceId) => metadataFailedDeviceIds.push(deviceId),
  });
  const plan = planHistoricalDataExport(selectedDeviceIds, descriptionsByDevice);
  const { requests } = plan;
  const unavailableDeviceIds = plan.unavailableDeviceIds.filter((id) => !metadataFailedDeviceIds.includes(id));
  const tasks = requests.map(({ deviceId, requestSpec }) => async () => {
    const requestUrl = buildHistoryUrl(projectName, deviceId, filters, {
      metric: requestSpec.queryValue,
      phase: requestSpec.phase,
    });
    state.latestApiUrls.push(requestUrl);
    const xmlText = await getText(requestUrl, "application/xml", { signal: filters.signal });
    return normalizeHistoricalDataExportXml(xmlText, deviceId, requestSpec);
  });
  if (!tasks.length) {
    throw new Error(metadataFailedDeviceIds.length
      ? "Historical parameter discovery failed for the selected devices."
      : "The selected devices expose no historical value types.");
  }
  const settled = await runTaskPool(tasks, {
    concurrency: 8,
    signal: filters.signal,
    onProgress: options.onProgress,
  });
  const fulfilled = settled.filter((item) => item.status === "fulfilled");
  if (!fulfilled.length) {
    throw new Error("All historical value requests failed for the selected devices.");
  }
  return {
    unavailableDeviceIds,
    metadataFailedDeviceIds,
    failedRequestCount: settled.length - fulfilled.length,
    rows: fulfilled
      .flatMap((item) => item.value)
      .sort((left, right) =>
        compareTextValues(left.Timestamp, right.Timestamp) ||
        compareTextValues(left["Device ID"], right["Device ID"]) ||
        compareTextValues(left.Value, right.Value) ||
        compareTextValues(left.Type, right.Type)
      ),
  };
}

function normalizeHistoricalDataExportXml(xmlText, deviceId, requestSpec) {
  if (!xmlText || !xmlText.trim()) return [];
  const xml = new DOMParser().parseFromString(xmlText, "application/xml");
  if (xml.querySelector("parsererror")) {
    throw new Error("Historical value response is not valid XML.");
  }
  const valueType = xml.querySelector("valuelist > valueType");
  const value = valueType?.querySelector("value")?.textContent?.trim() || requestSpec.value;
  const type = valueType?.querySelector("type")?.textContent?.trim() || requestSpec.type;
  const typeName = valueType?.querySelector("typeName")?.textContent?.trim() || requestSpec.typeName;
  const valueName = valueType?.querySelector("valueName")?.textContent?.trim() || requestSpec.valueName;
  const unit = valueType?.querySelector("unit")?.textContent?.trim() || requestSpec.unit;
  return Array.from(xml.querySelectorAll("valuelist > values")).map((node) => {
    const startTimeNs = node.querySelector("startTime")?.textContent?.trim() || "";
    const timestamp = nanoEpochToIso(startTimeNs) || startTimeNs;
    const minimum = roundTo2Decimals(readXmlNodeText(node, ["min"]));
    const maximum = roundTo2Decimals(readXmlNodeText(node, ["max"]));
    const averageRaw = readXmlNodeText(node, ["avg", "average", "mean", "value"]);
    return {
      _capturedAt: timestamp,
      Timestamp: formatTimestamp(timestamp),
      Device: getDeviceDisplayName(deviceId),
      "Device ID": String(deviceId),
      Value: value,
      Type: type,
      "Type Name": typeName,
      "Value Name": valueName,
      Unit: unit,
      Minimum: minimum,
      Average: roundTo2Decimals(averageRaw) || deriveAverageFromBounds(minimum, maximum),
      Maximum: maximum,
    };
  });
}

async function fetchBillingIntervalReadings(projectName, deviceIds, filters, options = {}) {
  const timebase = options.timebase || resolveBillingTimebase();
  const descriptionsByDevice = await fetchDeviceValueDescriptionsForDevices(
    projectName,
    deviceIds,
    { signal: filters.signal }
  );
  const urls = [];
  const tasks = [];

  deviceIds.forEach((deviceId) => {
    const requestSpecs = selectBillingRequestSpecs(
      buildNominalRequestSpecsForDevice(
        descriptionsByDevice.get(String(deviceId)) || [],
        { fallbackToLegacyExtraMetrics: false }
      )
    );
    requestSpecs.forEach((requestSpec) => {
      tasks.push(async () => {
        const requestUrl = buildHistoryUrl(
          projectName,
          deviceId,
          { ...filters, type: "histvalues", timebase },
          { metric: requestSpec.queryValue, phase: requestSpec.phase }
        );
        urls.push(requestUrl);
        const xmlText = await getText(requestUrl, "application/xml", { signal: filters.signal });
        return normalizeNominalValueXml(
          xmlText,
          deviceId,
          requestSpec.metricName,
          requestSpec.phase
        );
      });
    });
  });

  if (!tasks.length) {
    throw new Error("Selected devices expose no billing energy or demand parameters.");
  }

  const settled = await runTaskPool(tasks, {
    concurrency: 8,
    signal: filters.signal,
    onProgress: ({ completed, total }) =>
      options.onProgress?.({ phase: "data", completed, total }),
  });
  const readings = choosePowerFactorReadings(settled
    .filter((item) => item.status === "fulfilled")
    .flatMap((item) => item.value));
  if (!readings.length) {
    throw new Error("GridVis returned no interval billing data.");
  }
  const hasImportedEnergy = readings.some((reading) =>
    Number.isFinite(parseNumericValue(reading?.metrics?.ACTIVE_ENERGY_CONSUMED_Min)) &&
    Number.isFinite(parseNumericValue(reading?.metrics?.ACTIVE_ENERGY_CONSUMED_Max))
  );
  if (!hasImportedEnergy) {
    throw new Error("GridVis returned no imported-energy intervals; using report aggregates.");
  }
  const failedRequests = settled.filter((item) => item.status === "rejected").length;
  return {
    readings,
    timebase,
    urls,
    warning: failedRequests
      ? `${failedRequests} interval billing request(s) failed; affected meters may be unavailable.`
      : "",
  };
}

function selectBillingRequestSpecs(requestSpecs) {
  const billingMetrics = new Set([
    "ACTIVE_ENERGY_CONSUMED",
    "ACTIVE_ENERGY_SUPPLIED",
    "POWER_ACTIVE_SUM",
    "POWER_FACTOR",
    "POWER_APPARENT_SUM",
  ]);
  return dedupeNominalRequestSpecs(
    (Array.isArray(requestSpecs) ? requestSpecs : []).filter((requestSpec) =>
      billingMetrics.has(String(requestSpec?.metricName || "").trim().toUpperCase())
    )
  );
}

function resolveBillingTimebase() {
  return selectBillingTimebase(estimateSelectedRangeDays());
}

async function fetchReportRows(projectName, deviceIds, filters) {
  logApi("Generate report filters", { projectName, deviceIds, filters });
  state.latestApiUrls = [];

  const requests = [];
  if (filters.type === "hist-events") {
    deviceIds.forEach((deviceId) => {
      requests.push(
        async () => {
          const requestUrl = buildHistoryUrl(projectName, deviceId, filters);
          state.latestApiUrls.push(requestUrl);
          const payload = await getHistoricalEventsJson(requestUrl, filters.signal);
          return normalizeHistoricalEvents(payload, deviceId);
        }
      );
    });
  } else {
    const valueDescriptionsByDevice = await fetchDeviceValueDescriptionsForDevices(
      projectName,
      deviceIds,
      {
        signal: filters.signal,
        onProgress: ({ completed, total }) =>
          filters.onProgress?.({ phase: "descriptions", completed, total }),
      }
    );
    deviceIds.forEach((deviceId) => {
      const requestSpecs = buildNominalRequestSpecsForDevice(
        valueDescriptionsByDevice.get(String(deviceId)) || [],
        {
          fallbackToLegacyExtraMetrics: true,
        }
      );
      const pfSpecs = requestSpecs.filter((spec) => spec.metricName === "POWER_FACTOR");
      const rangeWindow = filters.malaysiaDaily ? malaysiaDailyWindow(filters.range, filters.startDate, filters.endDate) : null;
      const rangeStart = Number(rangeWindow?.start?.slice(7)) * 1000;
      const rangeEnd = Number(rangeWindow?.end?.slice(7)) * 1000;
      const pfDays = [];
      if (Number.isFinite(rangeStart) && Number.isFinite(rangeEnd)) {
        for (let day = rangeStart; day <= rangeEnd; day += 86400000) pfDays.push(day);
      }
      if (pfSpecs.length && pfDays.length) {
        requests.push(() => fetchPowerFactorByPriority(pfSpecs, pfDays, (spec, missingDays) => {
          const requestUrl = buildHistoryUrl(projectName, deviceId, filters, { metric: spec.queryValue, phase: spec.phase });
          state.latestApiUrls.push(requestUrl);
          return fetchNominalReportReadings(requestUrl, projectName, deviceId, filters, spec.queryValue, spec.metricName, spec.phase, spec.nativeTimebases, missingDays);
        }));
      }
      requestSpecs.filter((spec) => !pfDays.length || spec.metricName !== "POWER_FACTOR").forEach((requestSpec) => {
        const metric = requestSpec.metricName;
        const phase = requestSpec.phase;
        const queryValue = requestSpec.queryValue;
        requests.push(
          async () => {
            const requestUrl = buildHistoryUrl(projectName, deviceId, filters, {
              metric: queryValue,
              phase,
            });
            state.latestApiUrls.push(requestUrl);
            return fetchNominalReportReadings(requestUrl, projectName, deviceId,
              filters, queryValue, metric, phase, requestSpec.nativeTimebases);
          }
        );
      });
      if (!requestSpecs.length) {
        API_CONFIG.nominalValueMetrics.forEach((metric) => {
          API_CONFIG.nominalValuePhases.forEach((phase) => {
            requests.push(
              async () => {
                const requestUrl = buildHistoryUrl(projectName, deviceId, filters, { metric, phase });
                state.latestApiUrls.push(requestUrl);
                return fetchNominalReportReadings(requestUrl, projectName, deviceId,
                  filters, metric, metric, phase);
              }
            );
          });
        });
      }
    });
  }

  const settled = await runTaskPool(requests, {
    concurrency: 8,
    signal: filters.signal,
    onProgress: ({ completed, total }) => {
      setStatus(`Loading report data: ${completed}/${total}`);
      filters.onProgress?.({ phase: "data", completed, total });
    },
  });
  if (filters.type === "hist-events") filters.onEventFailures?.(collectFailedEventDevices(settled, deviceIds));
  const fulfilled = settled.filter((item) => item.status === "fulfilled");
  if (!fulfilled.length) {
    if (filters.type === "hist-events" && deviceIds.length) {
      throw new Error(`Event requests failed: ${collectFailedEventDevices(settled, deviceIds).map(formatPqFailedDevice).join("; ")}`);
    }
    const builtUrls = state.latestApiUrls.filter(Boolean);
    if (builtUrls.length) {
      console.error("All device history requests failed. Built URL(s):\n" + builtUrls.join("\n"));
    }
    throw new Error("All device history requests failed.");
  }

  return choosePowerFactorReadings(fulfilled.flatMap((item) => item.value));
}

function formatPqFailedDevice(failure) {
  const id = String(failure.deviceId || "");
  const label = getDeviceDisplayName(id);
  return `${label}${label === id ? "" : ` (${id})`}: ${failure.message}`;
}

async function getHistoricalEventsJson(url, parentSignal) {
  const controller = new AbortController();
  let timedOut = false;
  const abortFromParent = () => controller.abort();
  if (parentSignal?.aborted) controller.abort();
  else parentSignal?.addEventListener("abort", abortFromParent, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 30000);
  try {
    return await getJson(url, { signal: controller.signal });
  } catch (error) {
    if (timedOut && !parentSignal?.aborted) throw new Error("Timed out after 30 seconds");
    throw error;
  } finally {
    clearTimeout(timer);
    parentSignal?.removeEventListener("abort", abortFromParent);
  }
}

async function fetchNominalReportReadings(requestUrl, projectName, deviceId,
  filters, queryValue, metric, phase, nativeTimebases, requestedTimes = null) {
  const fetchPrimary = () => fetchNominalDailyReadings(requestUrl, projectName, deviceId, filters, queryValue, metric, phase);
  const timebases = (Array.isArray(nativeTimebases) ? nativeTimebases : [nativeTimebases]).map(Number).filter((seconds) => Number.isInteger(seconds) && seconds > 0 && seconds < 86400 && 86400 % seconds === 0);
  if (metric !== "POWER_FACTOR" || !filters.malaysiaDaily || !timebases.length) return fetchPrimary();
  const rangeWindow = malaysiaDailyWindow(filters.range, filters.startDate, filters.endDate);
  const start = Number(rangeWindow?.start?.slice(7)) * 1000;
  const end = Number(rangeWindow?.end?.slice(7)) * 1000;
  const expectedTimes = [];
  if (Number.isFinite(start) && Number.isFinite(end)) {
    for (let time = start; time <= end; time += 86400000) expectedTimes.push(time);
  }
  if (Array.isArray(requestedTimes)) {
    const requested = new Set(requestedTimes);
    for (let index = expectedTimes.length - 1; index >= 0; index--) if (!requested.has(expectedTimes[index])) expectedTimes.splice(index, 1);
  }
  const fetchNative = async (seconds, missingTimes) => {
    const requestBatch = async (days) => {
      const firstDay = days[0];
      const lastDay = days[days.length - 1];
      const toDate = (time) => new Date(time + 8 * 3600000).toISOString().slice(0, 10);
      const nativeUrl = buildHistoryUrl(projectName, deviceId, { ...filters, range: "custom", startDate: toDate(firstDay), endDate: toDate(lastDay), timebase: seconds }, { metric: queryValue, phase });
      state.latestApiUrls.push(nativeUrl);
      const xml = await getText(nativeUrl, "application/xml", { signal: filters.signal });
      const readings = normalizeNominalValueXml(xml, deviceId, metric, phase).filter((reading) => {
        const time = Date.parse(reading.capturedAt);
        return Number.isFinite(time) && time >= firstDay && time < lastDay + 86400000 && (time + 8 * 3600000) % (seconds * 1000) === 0;
      });
      return aggregateMalaysiaHourlyReadings(readings);
    };
    const tasks = batchPowerFactorDays(missingTimes).map((days) => () => fetchPowerFactorBatch(days, requestBatch));
    const settled = await runTaskPool(tasks, { concurrency: 2, signal: filters.signal });
    const errors = settled.flatMap((item) => item.status === "rejected" ? [item.reason] : item.value.errors);
    const readings = settled.filter((item) => item.status === "fulfilled").flatMap((item) => item.value.readings);
    if (errors.length && !readings.length) throw errors[0];
    if (errors.length) console.warn(`Some power factor native-interval requests failed on device ${deviceId}.`, errors);
    return readings;
  };
  const tryTimebase = (index, missingTimes) => index >= timebases.length
    ? fetchPrimary()
    : withPowerFactorNativeFallback(() => fetchNative(timebases[index], missingTimes), (remaining) => tryTimebase(index + 1, remaining), missingTimes);
  return tryTimebase(0, expectedTimes);
}

async function fetchNominalDailyReadings(requestUrl, projectName, deviceId,
  filters, queryValue, metric, phase) {
  const xmlText = await getText(requestUrl, "application/xml", { signal: filters.signal });
  const readings = normalizeNominalValueXml(xmlText, deviceId, metric, phase);
  if (!filters.malaysiaDaily || !readings.length ||
      readings.every((reading) => isMalaysiaMidnight(reading.capturedAt))) {
    return readings;
  }

  // A UTC-anchored 24-hour bucket starts at 08:00 MYT. Refetch aligned
  // one-hour buckets so the average actually covers the Malaysian day.
  const hourlyUrl = buildHistoryUrl(projectName, deviceId,
    { ...filters, timebase: 3600 }, { metric: queryValue, phase });
  state.latestApiUrls.push(hourlyUrl);
  const hourlyXml = await getText(hourlyUrl, "application/xml", { signal: filters.signal });
  const hourlyReadings = normalizeNominalValueXml(hourlyXml, deviceId, metric, phase);
  if (!hourlyReadings.length) {
    throw new Error(`Hourly readings are unavailable for ${metric} on device ${deviceId}; cannot calculate Malaysian daily averages.`);
  }
  return aggregateMalaysiaHourlyReadings(hourlyReadings);
}

async function fetchDeviceValueDescriptionsForDevices(projectName, deviceIds, options = {}) {
  const safeProjectName = String(projectName || "").trim();
  const safeDeviceIds = Array.isArray(deviceIds) ? deviceIds.map((deviceId) => String(deviceId || "").trim()).filter(Boolean) : [];
  const output = new Map();
  if (!safeProjectName || !safeDeviceIds.length) {
    return output;
  }

  const tasks = safeDeviceIds.map((deviceId) => async () => {
      try {
        const descriptions = await fetchDeviceValueDescriptions(safeProjectName, deviceId, {
          signal: options.signal,
        });
        output.set(deviceId, descriptions);
      } catch (error) {
        if (error?.name === "AbortError") throw error;
        console.warn(`Value description request failed for device ${deviceId}:`, error);
        options.onDeviceError?.(deviceId, error);
        output.set(deviceId, []);
      }
    });
  await runTaskPool(tasks, {
    concurrency: 6,
    signal: options.signal,
    onProgress: options.onProgress,
  });

  return output;
}

async function fetchDeviceValueDescriptions(projectName, deviceId, { force = false, signal } = {}) {
  const safeProjectName = String(projectName || "").trim();
  const safeDeviceId = String(deviceId || "").trim();
  if (!safeProjectName || !safeDeviceId) {
    return [];
  }

  const projectCache =
    state.deviceValueDescriptionsByProject[safeProjectName] ||
    (state.deviceValueDescriptionsByProject[safeProjectName] = {});

  if (!force && Array.isArray(projectCache[safeDeviceId])) {
    return projectCache[safeDeviceId];
  }

  const requestUrl = buildValueDescriptionsUrl(safeProjectName, safeDeviceId);
  const xmlText = await getText(requestUrl, "application/xml", { signal });
  const descriptions = normalizeValueDescriptionsXml(xmlText);
  projectCache[safeDeviceId] = descriptions;
  return descriptions;
}

function buildValueDescriptionsUrl(projectName, deviceId) {
  const path = buildApiPath("projects", projectName, "devices", deviceId, "hist", "values");
  return buildUrl(path);
}

function normalizeValueDescriptionsXml(xmlText) {
  if (!xmlText || !xmlText.trim()) {
    return [];
  }

  const xml = new DOMParser().parseFromString(xmlText, "application/xml");
  const parserError = xml.querySelector("parsererror");
  if (parserError) {
    throw new Error("Value descriptions response is not valid XML.");
  }

  return Array.from(xml.querySelectorAll("valueDescriptionEnts > value")).map((node) => ({
    id: String(node.querySelector("id")?.textContent?.trim() || ""),
    online: String(node.querySelector("online")?.textContent?.trim() || "").toLowerCase() === "true",
    timebase: String(node.querySelector("timebase")?.textContent?.trim() || ""),
    type: String(node.querySelector("valueType > type")?.textContent?.trim() || ""),
    typeName: String(node.querySelector("valueType > typeName")?.textContent?.trim() || ""),
    unit: String(node.querySelector("valueType > unit")?.textContent || "").trim(),
    value: String(node.querySelector("valueType > value")?.textContent?.trim() || ""),
    valueName: String(node.querySelector("valueType > valueName")?.textContent?.trim() || ""),
  }));
}

function buildNominalRequestSpecsForDevice(valueDescriptions, options = {}) {
  const safeDescriptions = Array.isArray(valueDescriptions) ? valueDescriptions : [];
  const fallbackToLegacyExtraMetrics = Boolean(options?.fallbackToLegacyExtraMetrics);
  const requestSpecs = [];

  API_CONFIG.nominalValueMetrics.forEach((metricName) => {
    const linePairs = metricName === "U_Effective" && API_CONFIG.nominalVoltageLinePairs.map((aliases) =>
      aliases.map((alias) => safeDescriptions.find((description) =>
        String(description?.value || "").toUpperCase() === metricName.toUpperCase() &&
        String(description?.type || "").toUpperCase() === alias.toUpperCase()
      )).find(Boolean)?.type || ""
    );
    const phases = linePairs && linePairs.every(Boolean)
      ? linePairs
      : API_CONFIG.nominalValuePhases;
    phases.forEach((phase) => {
      if (!safeDescriptions.length || safeDescriptions.some((description) =>
        String(description?.value || "").toUpperCase() === metricName.toUpperCase() &&
        String(description?.type || "").toUpperCase() === phase.toUpperCase()
      )) {
        requestSpecs.push({
          metricName,
          queryValue: metricName,
          phase,
        });
      }
    });
  });

  const powerFactorSources = planPowerFactorSources(safeDescriptions);
  for (const powerFactorSource of powerFactorSources) {
    requestSpecs.push({
      metricName: "POWER_FACTOR",
      queryValue: powerFactorSource.value,
      phase: powerFactorSource.type || null,
      nativeTimebases: powerFactorSource.nativeTimebases,
    });
  }

  const activePowerSource = resolveValueTypeCandidate(
    safeDescriptions,
    "PowerActive",
    CAPABILITY_TYPE_PREFERENCES.POWER_ACTIVE_SUM
  );
  if (activePowerSource) {
    requestSpecs.push({
      metricName: "POWER_ACTIVE_SUM",
      queryValue: activePowerSource.value,
      phase: activePowerSource.type || null,
    });
  }

  const apparentPowerSource = resolveValueTypeCandidate(safeDescriptions, "PowerApparent", CAPABILITY_TYPE_PREFERENCES.POWER_APPARENT_SUM);
  if (apparentPowerSource) requestSpecs.push({ metricName: "POWER_APPARENT_SUM", queryValue: apparentPowerSource.value, phase: apparentPowerSource.type || null });

  const consumedEnergySource = resolveValueTypeCandidate(
    safeDescriptions,
    "ActiveEnergyConsumed",
    CAPABILITY_TYPE_PREFERENCES.ACTIVE_ENERGY
  );
  if (consumedEnergySource) {
    requestSpecs.push({
      metricName: "ACTIVE_ENERGY_CONSUMED",
      queryValue: consumedEnergySource.value,
      phase: consumedEnergySource.type || null,
    });
  }

  const suppliedEnergySource = resolveValueTypeCandidate(
    safeDescriptions,
    "ActiveEnergySupplied",
    CAPABILITY_TYPE_PREFERENCES.ACTIVE_ENERGY
  );
  if (suppliedEnergySource) {
    requestSpecs.push({
      metricName: "ACTIVE_ENERGY_SUPPLIED",
      queryValue: suppliedEnergySource.value,
      phase: suppliedEnergySource.type || null,
    });
  }

  ["TOP_OIL_TEMPERATURE", "WINDING_TEMPERATURE"].forEach((metricKey) => {
    const definition = getExtraNominalMetricDefinition(metricKey);
    const source = resolveValueTypeCandidate(
      safeDescriptions,
      definition?.queryValue || metricKey
    );
    if (source) {
      requestSpecs.push({
        metricName: metricKey,
        queryValue: source.value,
        phase: source.type || null,
      });
    }
  });

  const externalTemperatureSource = resolveValueTypeCandidate(
    safeDescriptions,
    "Temperature",
    ["TEMP_EXTERN", "TEMP_EXtern", "TEMP_EXTERN".toLowerCase(), "Temp_Extern"]
  );
  if (externalTemperatureSource) {
    requestSpecs.push({
      metricName: "TEMPERATURE_EXTERNAL",
      queryValue: externalTemperatureSource.value,
      phase: externalTemperatureSource.type || null,
    });
  }

  requestSpecs.push(...buildUserDefinedReportRequestSpecs(safeDescriptions));

  if (!safeDescriptions.length && fallbackToLegacyExtraMetrics) {
    EXTRA_NOMINAL_METRIC_DEFINITIONS
      .filter((definition) =>
        String(definition?.queryValue || "").trim() &&
        !["V_UNBALANCE", "A_UNBALANCE", "LOAD_PERCENT"].includes(String(definition?.key || "").trim())
      )
      .forEach((definition) => {
        requestSpecs.push({
          metricName: definition.key,
          queryValue: definition.queryValue || definition.key,
          phase: null,
        });
      });
  }

  return dedupeNominalRequestSpecs(requestSpecs);
}

function dedupeNominalRequestSpecs(requestSpecs) {
  const seen = new Set();
  return (Array.isArray(requestSpecs) ? requestSpecs : []).filter((requestSpec) => {
    const key = [
      String(requestSpec?.metricName || "").trim().toUpperCase(),
      String(requestSpec?.queryValue || "").trim().toUpperCase(),
      String(requestSpec?.phase || "").trim().toUpperCase(),
    ].join("|");
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function deviceSupportsValueType(valueDescriptions, valueName, typeName = "") {
  return Boolean(resolveValueTypeCandidate(valueDescriptions, valueName, [typeName]));
}

function resolveValueTypeCandidate(valueDescriptions, valueName, preferredTypes = []) {
  const safeDescriptions = Array.isArray(valueDescriptions) ? valueDescriptions : [];
  const safeValueName = String(valueName || "").trim().toUpperCase();
  if (!safeValueName) {
    return null;
  }

  const matches = safeDescriptions.filter((description) =>
    String(description?.value || "").trim().toUpperCase() === safeValueName
  );
  if (!matches.length) {
    return null;
  }

  const safePreferredTypes = Array.isArray(preferredTypes)
    ? preferredTypes.map((type) => String(type || "").trim().toUpperCase()).filter(Boolean)
    : [];
  for (const preferredType of safePreferredTypes) {
    const match = matches.find(
      (description) => String(description?.type || "").trim().toUpperCase() === preferredType
    );
    if (match) {
      return match;
    }
  }

  return matches[0];
}

function buildHistoryUrl(projectName, deviceId, filters, nominalOptions = null) {
  const endpoint = filters.type === "hist-events" ? ["hist", "events"] : [API_CONFIG.nominalEndpointPath];
  const path = buildApiPath("projects", projectName, "devices", deviceId, ...endpoint);
  const url = new URL(buildUrl(path), window.location.origin);
  const windowQuery = buildTimeWindowQuery(filters);
  const params = new URLSearchParams();

  if (filters.type === "hist-events") {
    params.set("start", windowQuery.start);
    params.set("end", windowQuery.end);
    appendGridVisEventTypes(params);
    if (windowQuery.anchor) {
      params.set("anchor", windowQuery.anchor);
    }
  } else {
    // Keep the query parameter order as requested: value, type, timebase, start, end.
    const metric = nominalOptions?.metric || API_CONFIG.nominalValueMetrics[0];
    const hasExplicitPhase = Object.prototype.hasOwnProperty.call(nominalOptions || {}, "phase");
    const phase = hasExplicitPhase ? nominalOptions?.phase : API_CONFIG.nominalValuePhases[0];
    params.set("value", metric);
    if (phase !== null && phase !== undefined && String(phase).trim()) {
      params.set("type", phase);
    }
    params.set("timebase", String(filters.timebase || API_CONFIG.nominalValueTimebase));
    params.set("start", windowQuery.start);
    params.set("end", windowQuery.end);
    params.set("aggregate", "true");
    if (filters.malaysiaDaily) {
      params.set("timezone", MALAYSIA_TIME_ZONE);
    }
    if (windowQuery.anchor) {
      params.set("anchor", windowQuery.anchor);
    }
  }

  url.search = params.toString();

  return url.toString();
}

function buildTimeWindowQuery(filters) {
  if (filters.windowOverride) return filters.windowOverride;
  if (filters.malaysiaDaily) {
    const malaysiaWindow = malaysiaDailyWindow(filters.range, filters.startDate, filters.endDate);
    if (malaysiaWindow) return malaysiaWindow;
  }
  if (filters.range === "custom" && filters.startDate && filters.endDate) {
    // Custom dates come from <input type="date"> and should map to UTC day bounds.
    const startDate = new Date(`${filters.startDate}T00:00:00Z`);
    const endDate = new Date(`${filters.endDate}T23:59:59Z`);
    return {
      start: `UTCSEC_${Math.floor(startDate.getTime() / 1000)}`,
      end: `UTCSEC_${Math.floor(endDate.getTime() / 1000)}`,
    };
  }

  const calendarWindow = buildCalendarTimeWindowQuery(filters.range);
  if (calendarWindow) {
    return calendarWindow;
  }

  const named = API_CONFIG.namedRanges[filters.range];
  if (named) {
    return {
      start: named.start,
      end: named.end,
      anchor: API_CONFIG.namedAnchor || "",
    };
  }

  const days = API_CONFIG.utcRelativeRangesInDays[filters.range];
  if (days) {
    const now = new Date();
    const startDate = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
    return {
      start: `UTCSEC_${Math.floor(startDate.getTime() / 1000)}`,
      end: `UTCSEC_${Math.floor(now.getTime() / 1000)}`,
    };
  }

  return {
    start: "NAMED_Today",
    end: "NAMED_Today",
    anchor: API_CONFIG.namedAnchor || "",
  };
}

function normalizeNominalValueXml(xmlText, defaultDeviceId, metricName, phaseType) {
  if (!xmlText || !xmlText.trim()) {
    return [];
  }

  const xml = new DOMParser().parseFromString(xmlText, "application/xml");
  const parserError = xml.querySelector("parsererror");
  if (parserError) {
    throw new Error("NominalValue response is not valid XML.");
  }

  const typeNode = xml.querySelector("valuelist > valueType");
  const responseMetric = typeNode?.querySelector("value")?.textContent?.trim() || metricName;
  const responsePhase = typeNode?.querySelector("type")?.textContent?.trim() || phaseType;
  const responseUnit = typeNode?.querySelector("unit")?.textContent?.trim() || "";
  const extraMetricDefinition =
    getExtraNominalMetricDefinition(metricName) || getExtraNominalMetricDefinition(responseMetric);
  const targetColumn =
    getNominalColumnKey(metricName, phaseType) ||
    getNominalColumnKey(responseMetric, responsePhase) ||
    extraMetricDefinition?.key ||
    "";
  const unitColumn =
    getNominalUnitColumnKey(metricName) ||
    getNominalUnitColumnKey(responseMetric) ||
    extraMetricDefinition?.unitColumn ||
    "";
  if (!targetColumn) {
    logApi("Nominal value mapping failed", {
      metricName,
      phaseType,
      responseMetric,
      responsePhase,
    });
    return [];
  }

  const valueNodes = Array.from(xml.querySelectorAll("valuelist > values"));
  return valueNodes.map((node) => {
    const startTimeNs = node.querySelector("startTime")?.textContent?.trim() || "";
    const capturedAt = nanoEpochToIso(startTimeNs) || startTimeNs;
    const isPressure = targetColumn === "TX_PRESSURE";
    const normalizeReading = (value) => {
      if (targetColumn === "POWER_FACTOR" || targetColumn === "POWER_APPARENT_SUM") return String(value ?? "").trim();
      if (!isPressure) return roundTo2Decimals(value);
      const converted = pressureToMillibar(value, responseUnit);
      return converted === null ? String(value || "").trim() : String(converted);
    };
    const pressureUnitKnown = isPressure && pressureToMillibar(0, responseUnit) !== null;
    const minValue = normalizeReading(readXmlNodeText(node, ["min"]));
    const maxValue = normalizeReading(readXmlNodeText(node, ["max"]));
    const avgRaw = readXmlNodeText(node, ["avg", "average", "mean", "value"]);
    const avgValue = normalizeReading(avgRaw) ||
      (["POWER_FACTOR", "POWER_APPARENT_SUM"].includes(targetColumn) ? "" : deriveAverageFromBounds(minValue, maxValue));

    return {
      deviceId: String(defaultDeviceId),
      capturedAt,
      ...(targetColumn === "POWER_FACTOR" ? { powerFactorPhase: String(phaseType || responsePhase || "") } : {}),
      metrics: {
        [targetColumn]: avgValue,
        [`${targetColumn}_Min`]: minValue,
        [`${targetColumn}_Max`]: maxValue,
        ...(String(metricName).toUpperCase() === "U_EFFECTIVE"
          ? { V_BASIS: /^(L[123][\-]?L[123])$/i.test(String(phaseType || "")) ? "line-line" : "phase" }
          : {}),
        ...(unitColumn ? { [unitColumn]: pressureUnitKnown ? "mbar" : responseUnit } : {}),
      },
    };
  });
}

function readXmlNodeText(node, candidates) {
  for (const candidate of candidates) {
    const text = (node.querySelector(candidate)?.textContent || "").trim();
    if (text) {
      return text;
    }
  }
  return "";
}

function deriveAverageFromBounds(minValue, maxValue) {
  const minNum = Number(minValue);
  const maxNum = Number(maxValue);
  if (!Number.isFinite(minNum) || !Number.isFinite(maxNum)) {
    return "";
  }
  return ((minNum + maxNum) / 2).toFixed(2);
}

function roundTo2Decimals(value) {
  const text = value === null || value === undefined ? "" : String(value).trim();
  if (!text) {
    return "";
  }
  const num = Number(text);
  if (!Number.isFinite(num)) {
    return text;
  }
  return num.toFixed(2);
}

function normalizeHistoricalEvents(payload, defaultDeviceId) {
  return normalizeGridVisEvents(payload, defaultDeviceId);
}

function getNominalMetricDefinition(metricName) {
  const metric = String(metricName || "").toUpperCase();
  return NOMINAL_METRIC_DEFINITIONS[metric] || null;
}

function getExtraNominalMetricDefinitionByColumn(columnName) {
  const safeColumn = String(columnName || "").trim();
  return EXTRA_NOMINAL_METRIC_DEFINITIONS.find((definition) => definition.column === safeColumn) || null;
}

function getExtraNominalMetricDefinition(metricName) {
  const safeMetricName = String(metricName || "").trim().toUpperCase();
  if (!safeMetricName) {
    return null;
  }
  return (
    EXTRA_NOMINAL_METRIC_DEFINITIONS.find((definition) => {
      const definitionKey = String(definition?.key || "").trim().toUpperCase();
      const queryValue = String(definition?.queryValue || "").trim().toUpperCase();
      const column = String(definition?.column || "").trim().toUpperCase();
      return (
        safeMetricName === definitionKey ||
        safeMetricName === queryValue ||
        safeMetricName === column
      );
    }) || null
  );
}

function getPhaseNumber(phaseType) {
  const phaseText = String(phaseType || "").toUpperCase();
  const pairIndex = API_CONFIG.nominalVoltageLinePairs.findIndex((aliases) =>
    aliases.some((alias) => alias.toUpperCase() === phaseText)
  );
  if (pairIndex >= 0) {
    return pairIndex + 1;
  }
  const parsed = Number.parseInt(phaseText.replace(/[^\d]/g, ""), 10);
  if (Number.isInteger(parsed) && parsed > 0) {
    return parsed;
  }

  const phaseIndex = API_CONFIG.nominalValuePhases.findIndex(
    (phase) => String(phase || "").toUpperCase() === phaseText
  );
  if (phaseIndex >= 0) {
    return phaseIndex + 1;
  }
  return 0;
}

function getNominalColumnKey(metricName, phaseType) {
  const metricDef = getNominalMetricDefinition(metricName);
  const phaseNumber = getPhaseNumber(phaseType);
  if (!metricDef || !phaseNumber) {
    return "";
  }
  return `${metricDef.keyPrefix || metricDef.prefix || ""}${phaseNumber}`;
}

function getNominalUnitColumnKey(metricName) {
  const metricDef = getNominalMetricDefinition(metricName);
  return metricDef ? metricDef.unitColumn : "";
}

function buildNominalColumnLayout() {
  const tableColumns = [];
  const displayColumns = [];
  const valueColumns = [];
  const valueToUnitColumn = {};
  const unitColumns = new Set();
  const groups = [];

  API_CONFIG.nominalValueMetrics.forEach((metricName) => {
    const metricDef = getNominalMetricDefinition(metricName);
    if (!metricDef) {
      return;
    }

    API_CONFIG.nominalValuePhases.forEach((phaseName, phaseIndex) => {
      const phaseNumber = getPhaseNumber(phaseName) || phaseIndex + 1;
      const baseColumn = `${metricDef.keyPrefix || metricDef.prefix || ""}${phaseNumber}`;
      const groupColumns = [
        baseColumn,
        ...NOMINAL_EXTRA_SUFFIXES.map((suffix) => `${baseColumn}_${suffix}`),
      ];
      const start = tableColumns.length + displayColumns.length;

      displayColumns.push(...groupColumns);
      valueColumns.push(...groupColumns);
      groupColumns.forEach((columnName) => {
        valueToUnitColumn[columnName] = metricDef.unitColumn;
      });
      unitColumns.add(metricDef.unitColumn);

      groups.push({
        id: baseColumn,
        start,
        end: start + groupColumns.length - 1,
        columns: groupColumns,
        subHeaders: groupColumns.map((columnName, columnIndex) =>
          getNominalSubHeaderLabel(baseColumn, columnName, columnIndex)
        ),
      });
    });
  });

  EXTRA_NOMINAL_METRIC_DEFINITIONS.forEach((definition) => {
    if (!definition?.key) {
      return;
    }
    if (HIDDEN_NOMINAL_METRIC_KEYS.includes(String(definition.key))) {
      return;
    }
    displayColumns.push(definition.key);
    valueColumns.push(definition.key);
    if (definition.unitColumn) {
      valueToUnitColumn[definition.key] = definition.unitColumn;
      unitColumns.add(definition.unitColumn);
    }
  });

  return {
    columns: [...tableColumns, ...displayColumns],
    displayColumns,
    valueColumns,
    valueToUnitColumn,
    groups,
    metricKeys: [...valueColumns, ...Array.from(unitColumns)],
  };
}

function getNominalSubHeaderLabel(baseColumn, columnName, columnIndex) {
  if (columnIndex === 0 || columnName === baseColumn) {
    return "Avg";
  }
  const suffix = columnName.slice(baseColumn.length + 1);
  return suffix || columnName;
}

function nanoEpochToIso(value) {
  try {
    const ns = BigInt(String(value));
    const ms = Number(ns / 1000000n);
    if (!Number.isFinite(ms)) {
      return "";
    }
    return new Date(ms).toISOString();
  } catch (_error) {
    return "";
  }
}

function buildDeviceMetricsTable(readings, selectedDeviceIds) {
  const isEvents = state.selectedType === "hist-events";
  const nominalLayout = isEvents ? null : buildNominalColumnLayout();
  const includeDate = shouldIncludeDateColumn();
  const columns = isEvents
    ? includeDate
      ? ["Date", "Time", "Event"]
      : ["Time", "Event"]
    : nominalLayout.columns;
  const deviceTables = [];
  const selectedSet = new Set(selectedDeviceIds);
  const byDevice = new Map();

  readings.forEach((reading) => {
    if (!selectedSet.has(reading.deviceId)) {
      return;
    }
    if (!byDevice.has(reading.deviceId)) {
      byDevice.set(reading.deviceId, []);
    }
    byDevice.get(reading.deviceId).push(reading);
  });

  selectedDeviceIds.forEach((deviceId) => {
    const deviceRows = [];
    if (isEvents) {
      const deviceReadings = (byDevice.get(deviceId) || []).sort(
        (left, right) => new Date(left.capturedAt).getTime() - new Date(right.capturedAt).getTime()
      );
      deviceReadings.forEach((reading) => {
        const capturedAt = formatTimestamp(reading.capturedAt, MALAYSIA_TIME_ZONE);
        deviceRows.push({
          _capturedAt: capturedAt,
          Date: getDateKey(capturedAt),
          Time: getTimeKey(capturedAt),
          Event: reading.metrics?.Event ?? "",
        });
      });
    } else {
      const byTimestamp = new Map();
      (byDevice.get(deviceId) || []).forEach((reading) => {
        const key = String(reading.capturedAt || "");
        if (!key) {
          return;
        }
        if (!byTimestamp.has(key)) {
          byTimestamp.set(key, {
            capturedAt: key,
            metrics: Object.fromEntries(nominalLayout.metricKeys.map((column) => [column, ""])),
          });
        }
        const target = byTimestamp.get(key);
        Object.entries(reading.metrics || {}).forEach(([column, value]) => {
          target.metrics[column] = value;
        });
      });

      const mergedRows = Array.from(byTimestamp.values()).sort(
        (left, right) => new Date(left.capturedAt).getTime() - new Date(right.capturedAt).getTime()
      );

      mergedRows.forEach((entry) => {
        const capturedAt = formatTimestamp(entry.capturedAt, MALAYSIA_TIME_ZONE);
        const row = {
          _capturedAt: capturedAt,
        };
        Object.entries(entry.metrics || {}).forEach(([metricKey, value]) => {
          row[metricKey] = value;
        });
        nominalLayout.displayColumns.forEach((column) => {
          const unitColumn = nominalLayout.valueToUnitColumn[column];
          row[column] = formatValueWithUnit(
            entry.metrics[column],
            unitColumn ? entry.metrics[unitColumn] : ""
          );
        });
        deviceRows.push(row);
      });
    }

    const deviceRecord = getDeviceRecordById(deviceId);
    deviceTables.push({
      deviceId,
      label: getDeviceDisplayName(deviceId),
      substation: getDeviceSubstation(deviceRecord || deviceId),
      rows: deviceRows,
    });
  });

  deviceTables.sort(compareDeviceEntriesBySubstation);

  return {
    columns,
    columnGroups: [],
    deviceTables,
    deviceCount: selectedDeviceIds.length,
    readingCount: readings.filter((reading) => selectedSet.has(reading.deviceId)).length,
  };
}

function formatValueWithUnit(value, unit) {
  const text = value === null || value === undefined ? "" : String(value).trim();
  if (!text) {
    return "";
  }
  const unitText = unit === null || unit === undefined ? "" : String(unit).trim();
  return unitText ? `${text} ${unitText}` : text;
}

function formatTimestamp(value, timeZone = "") {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return String(value || "");
  }
  if (timeZone) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    }).formatToParts(date).map(({ type, value: part }) => [type, part]));
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  const second = String(date.getSeconds()).padStart(2, "0");
  return `${year}-${month}-${day} ${hour}:${minute}:${second}`;
}

function shouldIncludeDateColumn() {
  const range = String(state.selectedTimeRange || "");
  if (range === "today" || range === "yesterday") {
    return false;
  }
  if (range === "custom") {
    if (!customStartDate.value || !customEndDate.value) {
      return true;
    }
    return customStartDate.value !== customEndDate.value;
  }
  return true;
}

function getNominalReportColumns(includeDate = true) {
  return ["Substation", "Device", ...(includeDate ? ["Date"] : []), ...REPORT_METRIC_COLUMNS];
}

function getPowerQualityReportColumns(includeDate = true) {
  return [
    "Category",
    "Device",
    ...(includeDate ? ["Date"] : []),
    ...POWER_QUALITY_REPORT_BASE_COLUMNS.filter((column) => column !== "Category" && column !== "Device"),
  ];
}

function buildPowerQualityReportRows(readings) {
  const safeReadings = Array.isArray(readings) ? readings : [];
  const includeDate = shouldIncludeDateColumn();
  const rows = safeReadings
    .filter(isPowerQualityEvent)
    .map((reading) => {
      const capturedAt = formatTimestamp(reading?.capturedAt || "", MALAYSIA_TIME_ZONE);
      const eventType = String(
        reading?.metrics?.EventType ||
          reading?.metrics?.Event ||
          ""
      ).trim();
      if (!capturedAt || !eventType) {
        return null;
      }

      return {
        _capturedAt: capturedAt,
        _deviceId: String(reading?.deviceId || ""),
        Category: getDeviceReportCategory(reading?.deviceId),
        Device: getDeviceDisplayName(reading?.deviceId),
        ...(includeDate ? { Date: getDateKey(capturedAt) } : {}),
        "Start Time": getTimeKey(capturedAt),
        "Duration (ms)": formatPowerQualityNumber(reading?.metrics?.DurationMs, 0),
        "Min. Voltage": formatPowerQualityNumber(reading?.metrics?.MinVoltage, 2),
        "Max. Voltage": formatPowerQualityNumber(reading?.metrics?.MaxVoltage, 2),
        "Event Type": eventType,
        Phase: String(reading?.metrics?.Phase || "").trim(),
        "Event Voltage (Deviation)": formatPowerQualityEventVoltage(reading),
      };
    })
    .filter(Boolean);

  rows.sort((left, right) =>
    compareTextValues(left?.Category, right?.Category) ||
    compareTextValues(left?.Device, right?.Device) ||
    compareTextValues(left?._capturedAt, right?._capturedAt)
  );

  return rows;
}

function formatPowerQualityEventVoltage(reading) {
  const type = String(reading?.metrics?.EventType || "").toLowerCase();
  const raw = type === "voltageunder" || type === "voltageoutage"
    ? reading?.metrics?.MinVoltage
    : type === "voltageover" ? reading?.metrics?.MaxVoltage : "";
  const numeric = parseNumericValue(raw);
  return Number.isFinite(numeric) ? `${formatPowerQualityNumber(numeric, 2)} (deviation unavailable)` : "";
}

function getDeviceDisplayName(deviceId) {
  const match = getDeviceRecordById(deviceId);
  if (!match) {
    return deviceId;
  }
  const preferredLabel = getPreferredDeviceLabel(match);
  return preferredLabel || `${match.name} (${match.devid})`;
}

function getProjectDisplayName(projectName) {
  const match = state.projects.find((project) => project.pname === projectName);
  return match ? `${match.name} (${match.pname})` : projectName;
}

function renderDeviceTables(deviceTables, columnsOverride = null, columnGroupsOverride = null) {
  state.latestDeviceTables = Array.isArray(deviceTables) ? deviceTables : [];
  state.latestDatasetColumns = columnsOverride || [];
  state.latestDatasetColumnGroups = columnGroupsOverride || [];

  if (!state.latestDeviceTables.length) {
    state.activeDeviceTab = "";
    renderDeviceTabs();
    renderTable([], state.latestDatasetColumns, state.latestDatasetColumnGroups);
    return;
  }

  if (state.selectedType !== "hist-events") {
    state.activeDeviceTab = "";
    renderDeviceTabs();
    renderNominalCombinedTable();
    return;
  }

  const hasActiveDevice = state.latestDeviceTables.some(
    (deviceTable) => deviceTable.deviceId === state.activeDeviceTab
  );
  if (!hasActiveDevice) {
    state.activeDeviceTab = state.latestDeviceTables[0].deviceId;
  }

  renderDeviceTabs();
  renderActiveDeviceTable();
}

function renderDeviceTabs() {
  if (!deviceTabs) {
    return;
  }

  deviceTabs.innerHTML = "";
  if (state.selectedType !== "hist-events" || state.latestDeviceTables.length <= 1) {
    deviceTabs.classList.add("hidden");
    return;
  }

  deviceTabs.classList.remove("hidden");
  state.latestDeviceTables.forEach((deviceTable) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "device-tab";
    if (deviceTable.deviceId === state.activeDeviceTab) {
      button.classList.add("active");
    }
    button.textContent = deviceTable.label;
    button.addEventListener("click", () => {
      state.activeDeviceTab = deviceTable.deviceId;
      renderDeviceTabs();
      renderActiveDeviceTable();
    });
    deviceTabs.appendChild(button);
  });
}

function renderNominalCombinedTable() {
  const includeDate = shouldIncludeDateColumn();
  const nominalColumns = getNominalReportColumns(includeDate);
  const substationDeviceTables = (Array.isArray(state.latestDeviceTables) ? state.latestDeviceTables : [])
    .filter((deviceTable) => !isDeviceAssignedToMainIntake(deviceTable?.deviceId));
  const nominalTable = buildNominalRowsTable(
    substationDeviceTables,
    state.latestDatasetColumns,
    includeDate
  );

  renderTable(
    nominalTable?.rows || [],
    nominalTable?.columns || nominalColumns,
    [],
    nominalTable?.cellClasses || {}
  );
}

function renderMainIntakeReportTable(rows = null) {
  if (!mainIntakeReportSection || !mainIntakeReportTableHead || !mainIntakeReportTableBody) {
    return;
  }

  const safeRows =
    rows === null ? buildMainIntakeReportRows(state.projectName) : Array.isArray(rows) ? rows : [];
  const candidateColumns = shouldIncludeDateColumn()
    ? [...MAIN_INTAKE_REPORT_COLUMNS.slice(0, 2), "Date", ...MAIN_INTAKE_REPORT_COLUMNS.slice(2)]
    : MAIN_INTAKE_REPORT_COLUMNS;
  const columns = safeRows.length ? candidateColumns : getColumnsWithData(candidateColumns, safeRows);
  state.latestMainIntakeRows = safeRows;
  state.latestMainIntakeColumns = columns;
  mainIntakeReportTableHead.innerHTML = "";
  mainIntakeReportTableBody.innerHTML = "";

  if (state.selectedType === "hist-events" || !safeRows.length) {
    mainIntakeReportSection.classList.add("hidden");
    return;
  }

  mainIntakeReportSection.classList.remove("hidden");
  const standardRow = getTableStandardRow(columns);
  const mergedCellSpanMap = {
    "Main Intake": {},
  };
  let rowIndex = 0;
  while (rowIndex < safeRows.length) {
    const currentValue = String(safeRows[rowIndex]?.["Main Intake"] ?? "");
    let span = 1;
    while (
      rowIndex + span < safeRows.length &&
      String(safeRows[rowIndex + span]?.["Main Intake"] ?? "") === currentValue
    ) {
      span += 1;
    }
    mergedCellSpanMap["Main Intake"][rowIndex] = span;
    for (let offset = 1; offset < span; offset += 1) {
      mergedCellSpanMap["Main Intake"][rowIndex + offset] = 0;
    }
    rowIndex += span;
  }

  const headerRow = document.createElement("tr");
  columns.forEach((column) => {
    const th = document.createElement("th");
    th.textContent = column;
    headerRow.appendChild(th);
  });
  mainIntakeReportTableHead.appendChild(headerRow);

  if (standardRow) {
    const standardTr = document.createElement("tr");
    standardTr.classList.add("standard-row");
    columns.forEach((column) => {
      const td = document.createElement("td");
      td.textContent = standardRow?.[column] ?? "";
      standardTr.appendChild(td);
    });
    mainIntakeReportTableBody.appendChild(standardTr);
  }

  safeRows.forEach((row, rowIndex) => {
    const tr = document.createElement("tr");
    const cellClasses = getMainIntakeCellClasses(row);
    if (cellClasses._row) tr.classList.add(cellClasses._row);
    columns.forEach((column) => {
      const rowSpan = mergedCellSpanMap?.[column]?.[rowIndex];
      if (rowSpan === 0) {
        return;
      }
      const td = document.createElement("td");
      td.textContent = row?.[column] ?? "";
      if (cellClasses[column]) td.classList.add(cellClasses[column]);
      if (Number.isFinite(rowSpan) && rowSpan > 1) {
        td.rowSpan = rowSpan;
      }
      tr.appendChild(td);
    });
    mainIntakeReportTableBody.appendChild(tr);
  });
}

function getMainIntakeCellClasses(row) {
  const statuses = row?._analytics?.metricStatuses || {};
  const classes = Object.fromEntries(Object.entries(statuses).map(([column, status]) => [
    column, status === "fail" ? "value-fail" : status === "warning" ? "value-warn" : status === "pass" ? "value-pass" : "",
  ]));
  const evaluated = Object.values(statuses).filter((status) => status !== "unavailable");
  if (evaluated.length && evaluated.every((status) => status === "pass" || status === "warning")) {
    classes._row = "row-compliant";
    classes.Device = "device-compliant";
  }
  return classes;
}

function renderPowerQualityReportTable(rows = null) {
  if (!powerQualityReportSection || !powerQualityReportTableHead || !powerQualityReportTableBody) {
    return;
  }

  const safeRows = Array.isArray(rows) ? rows : [];
  const columns = getColumnsWithData(
    getPowerQualityReportColumns(shouldIncludeDateColumn()),
    safeRows
  );
  const mergedCellSpanMap = buildMergedCellSpanMapByColumn(safeRows, "Category");
  state.latestPowerQualityRows = safeRows;
  state.latestPowerQualityColumns = columns;
  powerQualityReportTableHead.innerHTML = "";
  powerQualityReportTableBody.innerHTML = "";

  if (state.selectedType === "hist-events" || !safeRows.length) {
    powerQualityReportSection.classList.add("hidden");
    return;
  }

  powerQualityReportSection.classList.remove("hidden");

  const headerRow = document.createElement("tr");
  columns.forEach((column) => {
    const th = document.createElement("th");
    th.textContent = column;
    headerRow.appendChild(th);
  });
  powerQualityReportTableHead.appendChild(headerRow);

  safeRows.forEach((row, rowIndex) => {
    const tr = document.createElement("tr");
    columns.forEach((column) => {
      const rowSpan = mergedCellSpanMap?.[column]?.[rowIndex];
      if (rowSpan === 0) {
        return;
      }
      const td = document.createElement("td");
      td.textContent = row?.[column] ?? "";
      if (Number.isFinite(rowSpan) && rowSpan > 1) {
        td.rowSpan = rowSpan;
      }
      tr.appendChild(td);
    });
    powerQualityReportTableBody.appendChild(tr);
  });
}

function renderActiveDeviceTable() {
  const activeDeviceTable =
    state.latestDeviceTables.find((deviceTable) => deviceTable.deviceId === state.activeDeviceTab) ||
    state.latestDeviceTables[0];

  if (!activeDeviceTable) {
    renderTable([], state.latestDatasetColumns, state.latestDatasetColumnGroups);
    return;
  }

  if (state.selectedType === "hist-events") {
    renderTable(activeDeviceTable.rows || [], state.latestDatasetColumns, []);
    return;
  }
}

function buildNominalRowsTable(deviceTables, metricColumns, includeDate = true) {
  const nominalColumns = getNominalReportColumns(includeDate);
  const byDate = new Map();

  [...(Array.isArray(deviceTables) ? deviceTables : []), ...state.latestSupportingDeviceTables].forEach((deviceTable) => {
    const rows = Array.isArray(deviceTable?.rows) ? deviceTable.rows : [];
    rows.forEach((row) => {
      const dateKey = getDateKey(row?._capturedAt || row?.Date);
      if (!byDate.has(dateKey)) {
        byDate.set(dateKey, new Map());
      }
      const byDevice = byDate.get(dateKey);
      if (!byDevice.has(deviceTable.deviceId)) {
        byDevice.set(deviceTable.deviceId, []);
      }
      byDevice.get(deviceTable.deviceId).push(row);
    });
  });

  const sortedDateKeys = Array.from(byDate.keys()).sort((left, right) =>
    String(left).localeCompare(String(right))
  );

  const outputEntries = [];

  sortedDateKeys.forEach((dateKey) => {
    const dateDeviceRows = byDate.get(dateKey) || new Map();

    (Array.isArray(deviceTables) ? deviceTables : []).forEach((deviceTable) => {
      const complianceRow = buildNominalDeviceComplianceRow(
        deviceTable.deviceId,
        deviceTable.label || deviceTable.deviceId || "",
        deviceTable.substation || getDeviceSubstation(deviceTable.deviceId),
        dateDeviceRows.get(deviceTable.deviceId) || [],
        metricColumns,
        dateDeviceRows
      );
      if (!complianceRow) {
        return;
      }
      const outputRow = {
        ...complianceRow.row,
        _analytics: buildAnalyticsRecordMetadataFromCellClasses(
          deviceTable.deviceId,
          deviceTable.label || deviceTable.deviceId || "",
          "substation",
          complianceRow.row?.Substation || deviceTable.substation || "Unassigned",
          complianceRow.cellClasses || {}
        ),
      };
      if (includeDate) {
        outputRow.Date = dateKey;
      }
      outputEntries.push({
        row: outputRow,
        cellClasses: complianceRow.cellClasses || {},
      });
    });
  });

  outputEntries.sort((leftEntry, rightEntry) =>
    compareNominalReportEntries(leftEntry, rightEntry, includeDate)
  );

  const rowsOut = [];
  const cellClasses = {};
  let previousDeviceGroupKey = "";
  let deviceGroupIndex = -1;
  outputEntries.forEach((entry, index) => {
    rowsOut.push(entry.row);
    const entryCellClasses = { ...(entry.cellClasses || {}) };

    if (includeDate) {
      const deviceGroupKey = String(
        entry.row?._analytics?.deviceId ||
          `${entry.row?.Substation || ""}\u0000${entry.row?.Device || ""}`
      );
      const isDeviceGroupStart = deviceGroupKey !== previousDeviceGroupKey;
      if (isDeviceGroupStart) {
        deviceGroupIndex += 1;
        previousDeviceGroupKey = deviceGroupKey;
      }

      entryCellClasses._row = [
        entryCellClasses._row,
        "device-group-row",
        deviceGroupIndex % 2 === 1 ? "device-group-alt" : "",
        isDeviceGroupStart && deviceGroupIndex > 0 ? "device-group-start" : "",
      ]
        .filter(Boolean)
        .join(" ");
    }

    cellClasses[index] = entryCellClasses;
  });

  return {
    columns: nominalColumns,
    rows: rowsOut,
    cellClasses,
  };
}

function getLatestDerivedMetricsFromGroupedRows(deviceId, groupedRowsByDevice, metricColumns) {
  const safeDeviceId = String(deviceId || "").trim();
  if (!safeDeviceId || !(groupedRowsByDevice instanceof Map)) {
    return null;
  }
  const rows = groupedRowsByDevice.get(safeDeviceId);
  if (!Array.isArray(rows) || !rows.length) {
    return null;
  }
  const latestRow = rows[rows.length - 1] || null;
  if (!latestRow) {
    return null;
  }
  return {
    ...latestRow,
    ...buildDerivedNominalMetrics(latestRow),
    ...buildTransformationRatioMetrics(safeDeviceId, latestRow, metricColumns, groupedRowsByDevice),
  };
}

function resolveVoltageMetricContext(
  deviceId,
  getMetricsForDevice,
  projectName = state.projectName,
  options = {}
) {
  const safeDeviceId = String(deviceId || "").trim();
  if (!safeDeviceId || typeof getMetricsForDevice !== "function") {
    return { lv: null, hv: null };
  }

  const mapping = getTransformerMappingForDevice(safeDeviceId, projectName);
  const currentVoltageClass = normalizeVoltageClass(getDeviceVoltageClass(safeDeviceId));
  const safeOptions = options && typeof options === "object" ? options : {};
  const lvFallbackClasses = Array.isArray(safeOptions?.lvFallbackClasses)
    ? safeOptions.lvFallbackClasses.map((value) => normalizeVoltageClass(value)).filter(Boolean)
    : ["400V"];
  const hvFallbackClasses = Array.isArray(safeOptions?.hvFallbackClasses)
    ? safeOptions.hvFallbackClasses.map((value) => normalizeVoltageClass(value)).filter(Boolean)
    : ["11kV", "33kV"];
  const expectedVoltageClasses = {
    lv: normalizeVoltageClass(safeOptions?.expectedVoltageClasses?.lv || ""),
    hv: normalizeVoltageClass(safeOptions?.expectedVoltageClasses?.hv || ""),
  };

  const buildVoltageContext = (side) => {
    const mappedDeviceId = String(
      side === "lv" ? mapping?.lvDeviceId || "" : mapping?.htDeviceId || ""
    ).trim();
    const fallbackClasses = side === "lv" ? lvFallbackClasses : hvFallbackClasses;
    const assignedSide = normalizeElectricalSide(safeOptions.currentSide);
    const fallbackToCurrentDevice = assignedSide
      ? assignedSide === (side === "hv" ? "HT" : "LV")
      : fallbackClasses.includes(currentVoltageClass);
    const sourceDeviceId = mappedDeviceId || (fallbackToCurrentDevice ? safeDeviceId : "");
    if (!sourceDeviceId) {
      return null;
    }

    const metricsRow = getMetricsForDevice(sourceDeviceId);
    if (!metricsRow) {
      return null;
    }

    const displayVoltage = getLineVoltageDisplayValue(metricsRow);

    return {
      deviceId: sourceDeviceId,
      voltageClass: normalizeVoltageClass(getDeviceVoltageClass(sourceDeviceId)),
      expectedVoltageClass: expectedVoltageClasses[side] || "",
      metricsRow,
      basis: metricsRow?.V_BASIS || "phase",
      value: displayVoltage.value,
      estimated: displayVoltage.estimated,
    };
  };

  return {
    lv: buildVoltageContext("lv"),
    hv: buildVoltageContext("hv"),
  };
}

function formatVoltageChannelDisplay(context, value) {
  if (!Number.isFinite(context?.value)) return value;
  return `${value} (${context.estimated ? "Calculated" : "Direct"})`;
}

function evaluateVoltageContextCompliance(voltageContext, parameterLabel) {
  const context = voltageContext && typeof voltageContext === "object" ? voltageContext : null;
  const tolerance = getVoltageToleranceForClass(context?.expectedVoltageClass);
  const result = evaluateVoltageAgainstTolerance(context?.metricsRow, tolerance);
  if (!result.available) {
    return {
      available: false,
      pass: false,
      failedChannels: [],
      failedDetails: [],
    };
  }
  const labels = context?.basis === "line-line"
    ? ["L1-L2", "L2-L3", "L3-L1"]
    : ["L1", "L2", "L3"];
  const failed = result.failures.map((failure) => ({ ...failure, label: labels[Number(failure.key.slice(1)) - 1] }));
  return {
    available: true,
    pass: failed.length === 0,
    warning: result.warning,
    failedChannels: [...new Set(failed.map((channel) => channel.label))],
    failedDetails: failed.map((channel) => {
      return {
        parameter: parameterLabel,
        channel: channel.label,
        bound: channel.bound,
        value: formatMeasuredValue(channel.value, channel.value, "V", 5),
        limit: formatToleranceValue(channel.limit, "V", 5),
        operator: channel.operator,
      };
    }),
  };
}

function buildNominalDeviceComplianceRow(
  deviceId,
  deviceLabel,
  substationLabel,
  rows,
  metricColumns,
  groupedRowsByDevice = new Map()
) {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (!safeRows.length) {
    return null;
  }

  const latestRow = safeRows[safeRows.length - 1] || {};
  const transformationRatioMetrics = buildTransformationRatioMetrics(
    deviceId,
    latestRow,
    metricColumns,
    groupedRowsByDevice
  );
  const derivedNominalMetrics = buildDerivedNominalMetrics(latestRow);
  const ratioRow = {
    ...latestRow,
    ...derivedNominalMetrics,
    ...transformationRatioMetrics,
  };
  const voltageContext = resolveVoltageMetricContext(
    deviceId,
    (lookupDeviceId) =>
      String(lookupDeviceId || "").trim() === String(deviceId || "").trim()
        ? ratioRow
        : getLatestDerivedMetricsFromGroupedRows(lookupDeviceId, groupedRowsByDevice, metricColumns),
    state.projectName,
    {
      lvFallbackClasses: [SUBSTATION_VOLTAGE_CONTEXT.lvClass],
      hvFallbackClasses: [SUBSTATION_VOLTAGE_CONTEXT.hvClass],
      expectedVoltageClasses: {
        lv: SUBSTATION_VOLTAGE_CONTEXT.lvClass,
        hv: SUBSTATION_VOLTAGE_CONTEXT.hvClass,
      },
    }
  );
  const lvVoltageCompliance = evaluateVoltageContextCompliance(voltageContext.lv, "LV Voltage");
  const hvVoltageCompliance = evaluateVoltageContextCompliance(voltageContext.hv, "HV Voltage");
  const loadPercentCompliance = evaluateSingleMetricCompliance(
    ratioRow,
    "LOAD_PERCENT",
    "Load",
    { deviceId }
  );
  const vUnbalanceCompliance = evaluateSingleMetricCompliance(
    ratioRow,
    "V_UNBALANCE",
    "LV Voltage Unbalance",
    { deviceId }
  );
  const aUnbalanceCompliance = evaluateSingleMetricCompliance(
    ratioRow,
    "A_UNBALANCE",
    "LV Current Unbalance",
    { deviceId }
  );
  const powerFactorCompliance = evaluateSingleMetricCompliance(
    ratioRow,
    "POWER_FACTOR",
    "LV Power Factor",
    { deviceId }
  );
  const temperatureCompliance = evaluateTransformerSensor(ratioRow, "TX_TEMPERATURE");
  const pressureCompliance = evaluateTransformerSensor(ratioRow, "TX_PRESSURE");
  const deviceHighlightComplianceResults = [
    lvVoltageCompliance,
    hvVoltageCompliance,
    loadPercentCompliance,
    vUnbalanceCompliance,
    aUnbalanceCompliance,
    powerFactorCompliance,
    temperatureCompliance,
    pressureCompliance,
  ].filter((result) => result?.available);
  const isFullyCompliant =
    deviceHighlightComplianceResults.length > 0 &&
    deviceHighlightComplianceResults.every((result) => result?.available && result.pass);

  return {
    row: {
      Substation: substationLabel || getDeviceSubstation(deviceId),
      Device: deviceLabel,
      "LV Voltage": formatVoltageChannelDisplay(voltageContext.lv, getMetricCellDisplayValue(
        lvVoltageCompliance,
        formatMeasuredValue(voltageContext.lv?.value, parseNumericValue(voltageContext.lv?.value), "V", 5),
        { showFailureDetails: true, voltageBreachesOnly: true }
      )),
      "HV Voltage": formatVoltageChannelDisplay(voltageContext.hv, getMetricCellDisplayValue(
        hvVoltageCompliance,
        formatMeasuredValue(voltageContext.hv?.value, parseNumericValue(voltageContext.hv?.value), "V", 5),
        { showFailureDetails: true, voltageBreachesOnly: true }
      )),
      Load: getMetricCellDisplayValue(
        loadPercentCompliance,
        formatMeasuredValue(ratioRow?.LOAD_PERCENT, parseNumericValue(ratioRow?.LOAD_PERCENT), "%", 5)
      ),
      "LV Power Factor": getMetricCellDisplayValue(
        powerFactorCompliance,
        formatMeasuredValue(ratioRow?.POWER_FACTOR, parseNumericValue(ratioRow?.POWER_FACTOR), "", 5)
      ),
      "LV Voltage Unbalance": getMetricCellDisplayValue(
        vUnbalanceCompliance,
        formatMeasuredValue(ratioRow?.V_UNBALANCE, parseNumericValue(ratioRow?.V_UNBALANCE), "%", 5)
      ),
      "LV Current Unbalance": getMetricCellDisplayValue(
        aUnbalanceCompliance,
        formatMeasuredValue(ratioRow?.A_UNBALANCE, parseNumericValue(ratioRow?.A_UNBALANCE), "%", 5)
      ),
      "TX Temperature": formatMappedReportMetric(
        ratioRow,
        "TX_TEMPERATURE",
        "TxTemperatureUnit",
        "degC"
      ),
      "TX Pressure": formatMappedReportMetric(
        ratioRow,
        "TX_PRESSURE",
        "TxPressureUnit",
        ""
      ),
    },
    cellClasses: {
      "LV Voltage": getComplianceStatusClass(lvVoltageCompliance),
      "HV Voltage": getComplianceStatusClass(hvVoltageCompliance),
      Load: getComplianceStatusClass(loadPercentCompliance),
      "LV Power Factor": getComplianceStatusClass(powerFactorCompliance),
      "LV Voltage Unbalance": getComplianceStatusClass(vUnbalanceCompliance),
      "LV Current Unbalance": getComplianceStatusClass(aUnbalanceCompliance),
      "TX Temperature": getComplianceStatusClass(temperatureCompliance),
      "TX Pressure": getComplianceStatusClass(pressureCompliance),
      _row: isFullyCompliant ? "row-compliant" : "",
    },
  };
}

function getBaseMetricsByPrefix(metricColumns, prefix) {
  const safePrefix = String(prefix || "").toUpperCase();
  const safeColumns = Array.isArray(metricColumns) ? metricColumns : [];
  const metricPattern = safePrefix === "V" ? /^V\d+$/ : /^A\d+$/;
  const metrics = safeColumns
    .filter((column) => typeof column === "string" && column && !column.includes("_"))
    .map((column) => normalizeMetricKey(column))
    .filter((metric) => metricPattern.test(metric));

  const unique = Array.from(new Set(metrics));
  unique.sort((left, right) => {
    const leftOrder = Number.parseInt(String(left).replace(/^[^\d]+/, ""), 10);
    const rightOrder = Number.parseInt(String(right).replace(/^[^\d]+/, ""), 10);
    return (Number.isFinite(leftOrder) ? leftOrder : 0) - (Number.isFinite(rightOrder) ? rightOrder : 0);
  });
  return unique;
}

function buildTransformationRatioMetrics(deviceId, latestRow, metricColumns, groupedRowsByDevice) {
  const mapping = getTransformerMappingForDevice(deviceId);
  if (!mapping) {
    return {};
  }

  const voltageMetrics = getBaseMetricsByPrefix(metricColumns, "V");
  if (!voltageMetrics.length) {
    return {};
  }

  const htRows = groupedRowsByDevice?.get(mapping.htDeviceId) || [];
  const lvRows = groupedRowsByDevice?.get(mapping.lvDeviceId) || [];
  const htLatestRow = htRows[htRows.length - 1] || (mapping.htDeviceId === deviceId ? latestRow : null);
  const lvLatestRow = lvRows[lvRows.length - 1] || (mapping.lvDeviceId === deviceId ? latestRow : null);
  const ratio = calculateTransformerRatio(htLatestRow, lvLatestRow, voltageMetrics);
  if (!ratio) {
    return {};
  }

  return {
    TRANSFORMATION_RATIO: ratio,
  };
}

function getMetricChannelLabel(metric) {
  const normalized = normalizeMetricKey(metric);
  const match = normalized.match(/^[VA](\d+)$/);
  if (!match) {
    return normalized;
  }

  const channelNumber = Number.parseInt(match[1], 10);
  if (channelNumber === 1) {
    return "1";
  }
  if (channelNumber === 2) {
    return "2";
  }
  if (channelNumber === 3) {
    return "3";
  }
  return `Channel ${channelNumber}`;
}

function formatMetricGroupAverageValue(latestRow, metrics) {
  if (!Array.isArray(metrics) || !metrics.length) {
    return "";
  }

  const avg = getMetricGroupAverageNumericValue(latestRow, metrics);
  if (!Number.isFinite(avg)) {
    return "";
  }
  return avg.toFixed(2);
}

function getMetricGroupAverageNumericValue(latestRow, metrics) {
  const numericValues = (Array.isArray(metrics) ? metrics : [])
    .map((metric) => parseNumericValue(latestRow?.[metric]))
    .filter((value) => Number.isFinite(value));
  if (!numericValues.length) {
    return Number.NaN;
  }
  return numericValues.reduce((sum, value) => sum + value, 0) / numericValues.length;
}

function evaluateMetricGroupCompliance(latestRow, metrics, context = {}) {
  if (!Array.isArray(metrics) || !metrics.length) {
    return {
      available: false,
      pass: false,
      failedChannels: [],
      failedDetails: [],
    };
  }

  const failedChannels = [];
  const failedDetails = [];
  let evaluatedMetricCount = 0;
  let pass = true;

  metrics.forEach((metric) => {
    const tolerance = getMetricTolerance(metric, context);
    const channelLabel = getMetricChannelLabel(metric);
    const groupLabel = String(metric || "").toUpperCase().startsWith("V") ? "V" : "A";
    const unit = groupLabel === "V" ? "V" : "A";
    const minRaw = latestRow?.[`${metric}_Min`];
    const maxRaw = latestRow?.[`${metric}_Max`];
    const minNumeric = parseNumericValue(minRaw);
    const maxNumeric = parseNumericValue(maxRaw);
    const hasTolerance =
      Number.isFinite(tolerance?.min) && Number.isFinite(tolerance?.max);
    if (!hasTolerance) {
      return;
    }
    evaluatedMetricCount += 1;
    const minPass = hasTolerance && Number.isFinite(minNumeric) && minNumeric >= tolerance.min;
    const maxPass = hasTolerance && Number.isFinite(maxNumeric) && maxNumeric <= tolerance.max;
    const metricPass = minPass && maxPass;

    if (!metricPass) {
      pass = false;
      failedChannels.push(channelLabel);
    }

    if (!minPass) {
      failedDetails.push({
        parameter: groupLabel,
        channel: channelLabel,
        bound: "Min",
        value: formatMeasuredValue(minRaw, minNumeric, unit, 5),
        limit: formatToleranceValue(tolerance?.min, unit, 5),
        operator: "<",
      });
    }
    if (!maxPass) {
      failedDetails.push({
        parameter: groupLabel,
        channel: channelLabel,
        bound: "Max",
        value: formatMeasuredValue(maxRaw, maxNumeric, unit, 5),
        limit: formatToleranceValue(tolerance?.max, unit, 5),
        operator: ">",
      });
    }
  });

  if (!evaluatedMetricCount) {
    return {
      available: false,
      pass: false,
      failedChannels: [],
      failedDetails: [],
    };
  }

  return { available: true, pass, failedChannels, failedDetails };
}

function evaluateSingleMetricCompliance(latestRow, metricKey, parameterLabel, context = {}) {
  const tolerance = getMetricTolerance(metricKey, context);
  const unit = getMetricUnitForParameter(parameterLabel);
  const upperOnly = ["V_UNBALANCE", "A_UNBALANCE"].includes(normalizeMetricKey(metricKey));
  const result = evaluateMetricValues(latestRow, metricKey, tolerance, { upperOnly });
  return {
    available: result.available,
    pass: result.pass,
    warning: result.warning,
    failedChannels: [],
    failedDetails: result.failures.map((failure) => ({
      parameter: parameterLabel,
      bound: failure.bound,
      value: formatMeasuredValue(failure.raw, failure.value, unit, 5),
      limit: formatToleranceValue(failure.limit, unit, 5),
      operator: failure.operator,
    })),
  };
}
function getMetricCellDisplayValue(complianceResult, fallbackValue = "", options = {}) {
  if (!complianceResult?.available) {
    return "N/A";
  }
  const valueText = String(fallbackValue ?? "").trim();
  if (complianceResult.pass) {
    return valueText || "N/A";
  }
  if (options.showFailureDetails) {
    if (options.voltageBreachesOnly) {
      return formatVoltageBreachValues(complianceResult.failedDetails) || valueText || "N/A";
    }
    const details = (complianceResult.failedDetails || [])
      .map(formatFailedDetailForMetricCell)
      .filter(Boolean);
    if (details.length) {
      return [valueText, ...details].filter(Boolean).join(" | ");
    }
  }
  return valueText || "N/A";
}

function formatFailedDetailForMetricCell(detail) {
  if (!detail || typeof detail !== "object") {
    return "";
  }
  const parameter = String(detail.parameter || "Metric").trim();
  const channel = String(detail.channel || "").trim();
  const bound = String(detail.bound || "Value").trim();
  const valueText = String(detail.value || "N/A").trim();
  const operator = String(detail.operator || "").trim();
  const limitText = String(detail.limit || "").trim();
  const compareText = operator && limitText ? `${valueText} ${operator} ${limitText}` : valueText;

  if (bound.toUpperCase() === "AVERAGE" && channel) {
    return `${channel}: ${compareText}`;
  }
  if (bound.toUpperCase() === "VALUE") {
    return `${parameter}: ${compareText}`;
  }
  const suffix = channel ? `${parameter} ${channel}` : parameter;
  return `${bound} ${suffix}: ${compareText}`;
}

function getComplianceStatusClass(complianceResult) {
  if (!complianceResult?.available) {
    return "";
  }
  if (!complianceResult.pass) {
    return "value-fail";
  }
  return complianceResult.warning ? "value-warn" : "value-pass";
}

function getMetricUnitForParameter(parameterLabel) {
  const key = String(parameterLabel || "").trim().toUpperCase();
  if (key === "LV VOLTAGE" || key === "HV VOLTAGE") {
    return "V";
  }
  if (key === "TOP OIL TEMPERATURE" || key === "WINDING TEMPERATURE" || key === "TX TEMPERATURE") {
    return "degC";
  }
  if (
    key === "LOAD" ||
    key === "LOAD %" ||
    key === "LOAD_PERCENT" ||
    key === "V UNBALANCE" ||
    key === "A UNBALANCE" ||
    key === "LV VOLTAGE UNBALANCE" ||
    key === "LV CURRENT UNBALANCE"
  ) {
    return "%";
  }
  return "";
}

function formatMeasuredValue(rawValue, numericValue, unit = "", significantDigits = 5) {
  if (Number.isFinite(numericValue)) {
    const numberText = formatCompactNumber(numericValue, significantDigits);
    return unit ? `${numberText}${unit}` : numberText;
  }
  const text = rawValue === null || rawValue === undefined ? "" : String(rawValue).trim();
  return text || "N/A";
}

function formatPowerQualityNumber(value, decimalPlaces = 2) {
  const numericValue = parseNumericValue(value);
  if (Number.isFinite(numericValue)) {
    return numericValue.toFixed(decimalPlaces);
  }
  const text = value === null || value === undefined ? "" : String(value).trim();
  return text;
}

function formatPowerQualityPercent(value) {
  const numericValue = parseNumericValue(value);
  if (Number.isFinite(numericValue)) {
    return `${numericValue.toFixed(2)}%`;
  }
  const text = value === null || value === undefined ? "" : String(value).trim();
  if (!text) {
    return "";
  }
  return /%$/.test(text) ? text : `${text}%`;
}

function formatMainIntakeMetricNumber(value, decimalPlaces = 2) {
  const numericValue = parseNumericValue(value);
  if (!Number.isFinite(numericValue)) {
    return "N/A";
  }
  return numericValue.toFixed(decimalPlaces);
}

function formatMainIntakeMetricPercent(value) {
  const numericValue = parseNumericValue(value);
  if (!Number.isFinite(numericValue)) {
    return "N/A";
  }
  return `${numericValue.toFixed(2)}%`;
}

function formatMainIntakeMetricTemperature(value) {
  const numericValue = parseNumericValue(value);
  if (!Number.isFinite(numericValue)) {
    return "N/A";
  }
  return `${numericValue.toFixed(2)}degC`;
}

function formatMappedReportMetric(row, metricKey, unitColumn, fallbackUnit = "") {
  const value = ["TX_PRESSURE", "TX_TEMPERATURE"].includes(metricKey) ? getTransformerSensorDisplayValue(row, metricKey) : row?.[metricKey];
  if (value === null || value === undefined || String(value).trim() === "") {
    return NON_POWER_DATA_PLACEHOLDER;
  }
  const unit = String(row?.[unitColumn] || fallbackUnit).trim();
  return formatValueWithUnit(roundTo2Decimals(value), unit);
}

function getDateKey(value) {
  const text = value === null || value === undefined ? "" : String(value).trim();
  const match = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (match) {
    return match[1];
  }
  if (!text) {
    return "Unknown";
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) {
    return text;
  }
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function getTimeKey(value) {
  const text = value === null || value === undefined ? "" : String(value).trim();
  const match = text.match(/\b(\d{2}:\d{2}:\d{2})\b/);
  if (match) {
    return match[1];
  }
  return text || "Unknown";
}

function buildMetricSummaryTable(rows, metricColumns) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const columns = ["Metric", "Avg", "Min", "Max", "Remark"];
  if (!safeRows.length) {
    return { columns, rows: [], cellClasses: {} };
  }

  const latestRow = safeRows[safeRows.length - 1] || {};

  const baseMetrics = Array.from(
    new Set(
      (Array.isArray(metricColumns) ? metricColumns : [])
        .filter((column) => typeof column === "string" && column && !column.includes("_"))
        .map((column) => column.trim())
    )
  );

  const rowsOut = [];
  const cellClasses = {};

  baseMetrics.forEach((metric, rowIndex) => {
    const tolerance = getMetricTolerance(metric);
    const avgValue = latestRow[metric] ?? "";
    const minValue = latestRow[`${metric}_Min`] ?? "";
    const maxValue = latestRow[`${metric}_Max`] ?? "";
    const avgCheck = evaluateTolerance(avgValue, tolerance);
    const minCheck = evaluateTolerance(minValue, tolerance);
    const maxCheck = evaluateTolerance(maxValue, tolerance);
    const isComply = avgCheck.pass && minCheck.pass && maxCheck.pass;

    rowsOut.push({
      Metric: getMetricDisplayName(metric),
      _TolMin: formatToleranceValue(tolerance?.min),
      _TolMax: formatToleranceValue(tolerance?.max),
      Avg: avgValue,
      Min: minValue,
      Max: maxValue,
      Remark: isComply ? "Comply" : "Not Comply",
    });

    cellClasses[rowIndex] = {
      Avg: avgCheck.pass ? "value-pass" : "value-fail",
      Min: minCheck.pass ? "value-pass" : "value-fail",
      Max: maxCheck.pass ? "value-pass" : "value-fail",
      Remark: isComply ? "remark-pass" : "remark-fail",
    };
  });

  return {
    columns,
    rows: rowsOut,
    cellClasses,
  };
}

function getMetricTolerance(metric, context = {}) {
  const metricKey = normalizeMetricKey(metric);
  const projectName = String(context?.projectName || state.projectName || "");
  const deviceOverride = getProjectThresholdOverrides(projectName)?.[String(context?.deviceId || "")]?.[metricKey];
  if (
    Number.isFinite(deviceOverride?.min) &&
    Number.isFinite(deviceOverride?.max)
  ) {
    return {
      min: Number(deviceOverride.min),
      max: Number(deviceOverride.max),
    };
  }
  if (/^V\d+$/.test(metricKey)) {
    const voltageClass = normalizeVoltageClass(context?.voltageClass || getDeviceVoltageClass(context?.deviceId));
    return getVoltageToleranceForClass(voltageClass);
  }
  return METRIC_TOLERANCES[metricKey] || null;
}

function getMetricDisplayName(metric) {
  const metricKey = normalizeMetricKey(metric);
  for (const definition of Object.values(NOMINAL_METRIC_DEFINITIONS)) {
    const keyPrefix = String(definition.keyPrefix || definition.prefix || "").toUpperCase();
    const displayPrefix = String(definition.displayPrefix || keyPrefix);
    if (keyPrefix && metricKey.startsWith(keyPrefix)) {
      return metricKey.replace(keyPrefix, displayPrefix);
    }
  }
  return metricKey;
}

function evaluateTolerance(value, tolerance) {
  if (!tolerance) {
    return { pass: false };
  }
  const numeric = parseNumericValue(value);
  if (!Number.isFinite(numeric)) {
    return { pass: false };
  }
  return {
    pass: numeric >= tolerance.min && numeric <= tolerance.max,
  };
}

function formatToleranceValue(value, unit = "", significantDigits = 5) {
  if (!Number.isFinite(value)) {
    return "";
  }
  const numberText = formatCompactNumber(value, significantDigits);
  return unit ? `${numberText}${unit}` : numberText;
}

function formatCompactNumber(value, significantDigits = 5) {
  if (!Number.isFinite(value)) {
    return "";
  }

  const safeDigits = Math.max(1, Number(significantDigits) || 5);
  const absolute = Math.abs(value);
  let scaled = value;
  let suffix = "";

  if (absolute >= 1000) {
    scaled = value / 1000;
    suffix = "k";
  }

  const scaledAbs = Math.abs(scaled);
  const digitsBeforeDecimal =
    scaledAbs > 0 ? Math.floor(Math.log10(scaledAbs)) + 1 : 1;
  const decimals = Math.max(0, safeDigits - digitsBeforeDecimal);
  const fixed = scaled.toFixed(decimals);
  const trimmed = fixed.replace(/(\.\d*?[1-9])0+$/u, "$1").replace(/\.0+$/u, "").replace(/\.$/u, "");
  return `${trimmed}${suffix}`;
}

function shouldRenderNominalToleranceHeader(columns, hasGroupedHeader) {
  if (hasGroupedHeader || state.selectedType === "hist-events") {
    return false;
  }
  const safeColumns = Array.isArray(columns) ? columns : [];
  return NOMINAL_STATUS_COLUMNS.some((column) => safeColumns.includes(column));
}

function getNominalHeaderUnitLabel(columnName) {
  const column = String(columnName || "");
  const extraMetricDefinition = getExtraNominalMetricDefinitionByColumn(column);
  if (extraMetricDefinition?.unitLabel) {
    return extraMetricDefinition.unitLabel;
  }
  return column;
}

function getNominalHeaderToleranceLabel(columnName) {
  const column = String(columnName || "");
  if (column === "TX Temperature") return "Alert >=70degC; Critical >=90degC";
  if (column === "TX Pressure") return "Alert >=200mbar; Critical >=250mbar";
  const extraMetricDefinition = getExtraNominalMetricDefinitionByColumn(column);
  if (extraMetricDefinition?.key) {
    return getToleranceRangeByMetricKey(extraMetricDefinition.key);
  }
  return "-";
}

function getToleranceRangeByPrefix(prefix, options = {}) {
  const includeUnits = Boolean(options?.includeUnits);
  const safePrefix = String(prefix || "").toUpperCase();
  if (safePrefix === "V") {
    return includeUnits ? "By class (V)" : "By class";
  }
  const ranges = Object.entries(METRIC_TOLERANCES || {})
    .filter(([metricKey, tolerance]) => {
      const normalized = normalizeMetricKey(metricKey);
      const isPhaseMetric =
        safePrefix === "V" ? /^V\d+$/.test(normalized) : /^A\d+$/.test(normalized);
      return isPhaseMetric && Number.isFinite(tolerance?.min) && Number.isFinite(tolerance?.max);
    })
    .map(([_metricKey, tolerance]) => {
      const unit = includeUnits ? (safePrefix === "A" ? "A" : "") : "";
      return `${formatToleranceValue(tolerance.min, unit)}-${formatToleranceValue(tolerance.max, unit)}`;
    });

  const uniqueRanges = Array.from(new Set(ranges));
  if (!uniqueRanges.length) {
    if (safePrefix === "A") {
      return "TBA";
    }
    return "-";
  }
  return uniqueRanges.length === 1 ? uniqueRanges[0] : uniqueRanges.join(", ");
}

function getToleranceRangeForVoltageClass(voltageClass, options = {}) {
  const includeUnits = Boolean(options?.includeUnits);
  const unit = includeUnits ? "V" : "";
  const tolerance = getVoltageToleranceForClass(voltageClass);
  if (!Number.isFinite(tolerance?.min) || !Number.isFinite(tolerance?.max)) {
    return "-";
  }
  return `${formatToleranceValue(tolerance.min, unit)}-${formatToleranceValue(tolerance.max, unit)}`;
}

function getTableStandardRow(columns) {
  const safeColumns = Array.isArray(columns) ? columns : [];
  if (!safeColumns.length) {
    return null;
  }

  if (safeColumns.includes("Main Intake")) {
    return buildMainIntakeStandardRow(safeColumns);
  }

  if (NOMINAL_STATUS_COLUMNS.some((column) => safeColumns.includes(column))) {
    return buildNominalStandardRow(safeColumns);
  }

  return null;
}

function buildNominalStandardRow(columns) {
  const row = {};
  columns.forEach((column) => {
    if (column === "Device") {
      row[column] = "Standard";
      return;
    }
    if (column === "Substation" || column === "Date") {
      row[column] = "";
      return;
    }
    if (column === "LV Voltage") {
      row[column] = getToleranceRangeForVoltageClass(SUBSTATION_VOLTAGE_CONTEXT.lvClass, { includeUnits: true });
      return;
    }
    if (column === "HV Voltage") {
      row[column] = getToleranceRangeForVoltageClass(SUBSTATION_VOLTAGE_CONTEXT.hvClass, { includeUnits: true });
      return;
    }
    row[column] = getNominalHeaderToleranceLabel(column);
  });
  row._isStandardRow = true;
  return row;
}

function buildMainIntakeStandardRow(columns) {
  const standards = {
    "Main Intake": "",
    Device: "Standard",
    "LV Voltage": getToleranceRangeForVoltageClass(MAIN_INTAKE_VOLTAGE_CONTEXT.lvClass, { includeUnits: true }),
    "HV Voltage": getToleranceRangeForVoltageClass(MAIN_INTAKE_VOLTAGE_CONTEXT.hvClass, { includeUnits: true }),
    Load: getToleranceRangeByMetricKey("LOAD_PERCENT", { includeUnits: true }),
    "LV Power Factor": getToleranceRangeByMetricKey("POWER_FACTOR", { includeUnits: true }),
    "LV Voltage Unbalance": getToleranceRangeByMetricKey("V_UNBALANCE", { includeUnits: true }),
    "LV Current Unbalance": getToleranceRangeByMetricKey("A_UNBALANCE", { includeUnits: true }),
    "TX Temperature": "Alert >=70degC; Critical >=90degC",
    "TX Pressure": "Alert >=200mbar; Critical >=250mbar",
  };

  const row = {};
  columns.forEach((column) => {
    row[column] = standards[column] ?? "";
  });
  row._isStandardRow = true;
  return row;
}

function getToleranceRangeByMetricKey(metricKey, options = {}) {
  const activeDeviceRange = getActiveDeviceToleranceRange(metricKey, options);
  if (activeDeviceRange) {
    return activeDeviceRange;
  }

  const includeUnits = Boolean(options?.includeUnits);
  const unit = includeUnits ? getToleranceUnitByMetricKey(metricKey) : "";
  const tolerance = getMetricTolerance(metricKey);
  if (normalizeMetricKey(metricKey) === "POWER_FACTOR") return `>=${formatToleranceValue(tolerance.min, unit)}`;
  if (!Number.isFinite(tolerance?.min) || !Number.isFinite(tolerance?.max)) {
    return "-";
  }
  if (["V_UNBALANCE", "A_UNBALANCE"].includes(normalizeMetricKey(metricKey))) {
    return `<=${formatToleranceValue(tolerance.max, unit)}`;
  }
  return `${formatToleranceValue(tolerance.min, unit)}-${formatToleranceValue(tolerance.max, unit)}`;
}

function getActiveDeviceToleranceRange(metricKey, options = {}) {
  const safeMetricKey = normalizeMetricKey(metricKey);
  const includeUnits = Boolean(options?.includeUnits);
  const unit = includeUnits ? getToleranceUnitByMetricKey(safeMetricKey) : "";
  const deviceIds = Array.from(
    new Set(
      (Array.isArray(state.latestDeviceTables) ? state.latestDeviceTables : [])
        .map((deviceTable) => String(deviceTable?.deviceId || ""))
        .filter(Boolean)
    )
  );

  if (!deviceIds.length) {
    return "";
  }

  const ranges = [];
  let hasOverride = false;

  deviceIds.forEach((deviceId) => {
    const override = getProjectThresholdOverrides(state.projectName)?.[deviceId]?.[safeMetricKey];
    if (Number.isFinite(override?.min) && Number.isFinite(override?.max)) {
      hasOverride = true;
    }

    const tolerance = getMetricTolerance(safeMetricKey, { deviceId });
    if (!Number.isFinite(tolerance?.min) || !Number.isFinite(tolerance?.max)) {
      return;
    }
    ranges.push(safeMetricKey === "POWER_FACTOR" ? `>=${formatToleranceValue(tolerance.min, unit)}` : ["V_UNBALANCE", "A_UNBALANCE"].includes(safeMetricKey)
      ? `<=${formatToleranceValue(tolerance.max, unit)}`
      : `${formatToleranceValue(tolerance.min, unit)}-${formatToleranceValue(tolerance.max, unit)}`);
  });

  if (!hasOverride || !ranges.length) {
    return "";
  }

  const uniqueRanges = Array.from(new Set(ranges));
  return uniqueRanges.length === 1 ? uniqueRanges[0] : "Device-specific";
}

function getToleranceUnitByMetricKey(metricKey) {
  const normalizedKey = String(metricKey || "").trim().toUpperCase();
  if (normalizedKey === "TOP_OIL_TEMPERATURE" || normalizedKey === "WINDING_TEMPERATURE") {
    return "degC";
  }
  if (
    normalizedKey === "LOAD_PERCENT" ||
    normalizedKey === "V_UNBALANCE" ||
    normalizedKey === "A_UNBALANCE"
  ) {
    return "%";
  }
  return "";
}

function shouldUseTwoRowToleranceHeader(columns) {
  return shouldRenderNominalToleranceHeader(columns, false);
}

function buildTwoRowHeaderContent(columns) {
  const safeColumns = Array.isArray(columns) ? columns : [];
  return {
    unitRow: safeColumns.map((column) => getNominalHeaderUnitLabel(column)),
    toleranceRow: safeColumns.map((column) => getNominalHeaderToleranceLabel(column)),
  };
}

function getRequirementToleranceLegendRows() {
  return [
    {
      metric: "LV Voltage",
      requirement: "Each available LV channel average and recorded extrema must stay within the table's nominal voltage range.",
      tolerance: "See table standard",
    },
    {
      metric: "HV Voltage",
      requirement: "Each available HV channel average and recorded extrema must stay within the table's nominal voltage range.",
      tolerance: "See table standard",
    },
    {
      metric: "Load",
      requirement: "Measured transformer loading must remain within rated capacity.",
      tolerance: getToleranceRangeByMetricKey("LOAD_PERCENT", { includeUnits: true }),
    },
    {
      metric: "LV Power Factor",
      requirement: "Measured value must stay within tolerance range.",
      tolerance: getToleranceRangeByMetricKey("POWER_FACTOR", { includeUnits: true }),
    },
    {
      metric: "LV Voltage Unbalance",
      requirement: "Measured value must stay within tolerance range.",
      tolerance: getToleranceRangeByMetricKey("V_UNBALANCE", { includeUnits: true }),
    },
    {
      metric: "LV Current Unbalance",
      requirement: "Measured value must stay within tolerance range.",
      tolerance: getToleranceRangeByMetricKey("A_UNBALANCE", { includeUnits: true }),
    },
  ];
}

function buildMergedCellSpanMap(rows, columns) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const safeColumns = Array.isArray(columns) ? columns : [];
  if (state.selectedType === "hist-events" || !safeColumns.includes("Substation")) {
    return {};
  }

  const spanMap = {
    Substation: {},
  };
  let rowIndex = 0;

  while (rowIndex < safeRows.length) {
    const currentValue = String(safeRows[rowIndex]?.Substation ?? "");
    let span = 1;
    while (
      rowIndex + span < safeRows.length &&
      String(safeRows[rowIndex + span]?.Substation ?? "") === currentValue
    ) {
      span += 1;
    }

    spanMap.Substation[rowIndex] = span;
    for (let offset = 1; offset < span; offset += 1) {
      spanMap.Substation[rowIndex + offset] = 0;
    }
    rowIndex += span;
  }

  return spanMap;
}

function buildMergedCellSpanMapByColumn(rows, columnName) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const safeColumnName = String(columnName || "").trim();
  if (!safeRows.length || !safeColumnName) {
    return {};
  }

  const spanMap = {
    [safeColumnName]: {},
  };
  let rowIndex = 0;

  while (rowIndex < safeRows.length) {
    const currentValue = String(safeRows[rowIndex]?.[safeColumnName] ?? "");
    let span = 1;
    while (
      rowIndex + span < safeRows.length &&
      String(safeRows[rowIndex + span]?.[safeColumnName] ?? "") === currentValue
    ) {
      span += 1;
    }

    spanMap[safeColumnName][rowIndex] = span;
    for (let offset = 1; offset < span; offset += 1) {
      spanMap[safeColumnName][rowIndex + offset] = 0;
    }
    rowIndex += span;
  }

  return spanMap;
}

function renderTable(
  rows,
  columnsOverride = null,
  columnGroupsOverride = null,
  cellClassesOverride = null
) {
  reportTableHead.innerHTML = "";
  reportTableBody.innerHTML = "";
  const candidateColumns = columnsOverride || (rows.length ? Object.keys(rows[0]) : []);
  const visibleColumns = state.selectedType === "histvalues" && candidateColumns.includes("Substation") && rows.length
    ? candidateColumns : getColumnsWithData(candidateColumns, rows);
  state.latestReportRows = rows;
  state.latestReportColumns = visibleColumns;
  state.latestColumnGroups = filterColumnGroups(
    columnGroupsOverride || [],
    candidateColumns,
    visibleColumns
  );
  state.latestCellClasses = cellClassesOverride || {};
  updateExportAvailability();

  if (!rows.length) {
    const colSpan = Math.max(1, state.latestReportColumns.length);
    reportTableBody.innerHTML = `<tr class="empty-row"><td colspan="${colSpan}">No report rows yet. Select devices and click "Generate Report".</td></tr>`;
    return;
  }

  const columns = state.latestReportColumns;
  const groupStartIndexes = new Set(state.latestColumnGroups.map((group) => group.start));
  const groupEndIndexes = new Set(state.latestColumnGroups.map((group) => group.end));
  const hasGroupedHeader = state.latestColumnGroups.length > 0;
  const mergedCellSpanMap = buildMergedCellSpanMap(rows, columns);

  if (hasGroupedHeader) {
    const topHeaderRow = document.createElement("tr");
    const childHeaderRow = document.createElement("tr");
    const firstGroupStart = state.latestColumnGroups[0].start;

    for (let columnIndex = 0; columnIndex < firstGroupStart; columnIndex += 1) {
      const th = document.createElement("th");
      th.textContent = columns[columnIndex];
      th.rowSpan = 2;
      topHeaderRow.appendChild(th);
    }

    state.latestColumnGroups.forEach((group) => {
      const groupHeader = document.createElement("th");
      groupHeader.textContent = group.id;
      groupHeader.colSpan = group.end - group.start + 1;
      groupHeader.classList.add("group-parent", "group-start", "group-end");
      topHeaderRow.appendChild(groupHeader);

      (group.subHeaders || []).forEach((label, offset) => {
        const columnIndex = group.start + offset;
        const th = document.createElement("th");
        th.textContent = label || columns[columnIndex];
        if (groupStartIndexes.has(columnIndex)) {
          th.classList.add("group-start");
        }
        if (groupEndIndexes.has(columnIndex)) {
          th.classList.add("group-end");
        }
        childHeaderRow.appendChild(th);
      });
    });

    reportTableHead.appendChild(topHeaderRow);
    reportTableHead.appendChild(childHeaderRow);
  } else {
    const headerRow = document.createElement("tr");
    columns.forEach((column, columnIndex) => {
      const th = document.createElement("th");
      th.textContent = column;
      if (groupStartIndexes.has(columnIndex)) {
        th.classList.add("group-start");
      }
      if (groupEndIndexes.has(columnIndex)) {
        th.classList.add("group-end");
      }
      headerRow.appendChild(th);
    });
    reportTableHead.appendChild(headerRow);
  }

  const standardRow = !hasGroupedHeader ? getTableStandardRow(columns) : null;
  if (standardRow) {
    const standardTr = document.createElement("tr");
    standardTr.classList.add("standard-row");
    columns.forEach((column, columnIndex) => {
      const td = document.createElement("td");
      td.textContent = standardRow?.[column] ?? "";
      if (groupStartIndexes.has(columnIndex)) {
        td.classList.add("group-start");
      }
      if (groupEndIndexes.has(columnIndex)) {
        td.classList.add("group-end");
      }
      standardTr.appendChild(td);
    });
    reportTableBody.appendChild(standardTr);
  }

  rows.forEach((row, rowIndex) => {
    const tr = document.createElement("tr");
    const rowClass = state.latestCellClasses?.[rowIndex]?._row;
    if (rowClass) {
      tr.classList.add(...String(rowClass).split(/\s+/).filter(Boolean));
    }
    columns.forEach((column, columnIndex) => {
      const rowSpan = mergedCellSpanMap?.[column]?.[rowIndex];
      if (rowSpan === 0) {
        return;
      }
      const td = document.createElement("td");
      const value = row[column];
      td.textContent = value === null || value === undefined ? "" : String(value);
      if (Number.isFinite(rowSpan) && rowSpan > 1) {
        td.rowSpan = rowSpan;
      }
      if (groupStartIndexes.has(columnIndex)) {
        td.classList.add("group-start");
      }
      if (groupEndIndexes.has(columnIndex)) {
        td.classList.add("group-end");
      }
      const cellClass = state.latestCellClasses?.[rowIndex]?.[column];
      if (cellClass) {
        td.classList.add(...String(cellClass).split(/\s+/).filter(Boolean));
      }
      if (column === "Device" && tr.classList.contains("row-compliant")) {
        td.classList.add("device-compliant");
      }
      if (column === "Device" && tr.classList.contains("device-group-row")) {
        td.classList.add("device-group-label");
      }
      tr.appendChild(td);
    });
    reportTableBody.appendChild(tr);
  });
}

function updateExportAvailability() {
  const hasPrimaryRows = Array.isArray(state.latestReportRows) && state.latestReportRows.length > 0;
  const hasMainIntakeRows = Array.isArray(state.latestMainIntakeRows) && state.latestMainIntakeRows.length > 0;
  const hasPowerQualityRows = Array.isArray(state.latestPowerQualityRows) && state.latestPowerQualityRows.length > 0;
  exportReportButton.disabled = !(hasPrimaryRows || hasMainIntakeRows || hasPowerQualityRows);
}

async function onExportReport() {
  if (!state.latestReportRows.length && !state.latestMainIntakeRows.length && !state.latestPowerQualityRows.length) {
    setStatus("No rows available to export.", true);
    return;
  }

  const format = exportFormatSelect.value;
  try {
    if (format === "csv") {
      exportCsv();
    } else if (format === "xlsx") {
      await exportExcel();
    } else if (format === "pdf") {
      exportPdf();
    } else {
      throw new Error(`Unsupported export format: ${format}`);
    }
    setStatus(`Export complete: ${format.toUpperCase()}`);
  } catch (error) {
    setStatus(`Export failed. ${error.message}`, true);
  }
}

function buildServerReportData() {
  const records = getLatestAnalyticsRecords();
  const events = getLatestAnalyticsEvents();
  const devices = (state.reportSession?.deviceIds || []).map((id) => {
    const deviceId = String(id);
    const sections = [];
    const primaryRows = state.latestReportRows.flatMap((row, index) => String(row?._analytics?.deviceId || "") === deviceId
      ? [{ ...row, _cellClasses: state.latestCellClasses?.[index] || {} }] : []);
    const intakeRows = state.latestMainIntakeRows.filter((row) => String(row?._analytics?.deviceId || "") === deviceId).map((row) => {
      const classes = Object.fromEntries(Object.entries(row?._analytics?.metricStatuses || {}).map(([key, status]) => [key, status === "fail" ? "value-fail" : status === "warning" ? "value-warn" : status === "pass" ? "value-pass" : ""]));
      return { ...row, _cellClasses: classes };
    });
    if (primaryRows.length) sections.push({ role: "table", title: "Substation", columns: state.latestReportColumns, standard: getTableStandardRow(state.latestReportColumns), rows: primaryRows });
    if (intakeRows.length) sections.push({ role: "table", title: "Main Intake", columns: state.latestMainIntakeColumns, standard: getTableStandardRow(state.latestMainIntakeColumns), rows: intakeRows });
    const pqRows = state.latestPowerQualityRows.filter((row) => String(row?._deviceId || "") === deviceId);
    if (pqRows.length) sections.push({ role: "table", title: "Power Quality Events", columns: state.latestPowerQualityColumns, rows: pqRows });
    const deviceRecords = records.filter((record) => String(record.deviceId) === deviceId);
    if (deviceRecords.length) {
      const summary = buildAnalyticsSummary(deviceRecords, events.filter((event) => String(event.deviceId) === deviceId));
      const columns = ["Parameter", "Pass", "Warning", "Failed", "No Data", "Compliance (%)"];
      const rows = summary.metrics.map((metric) => ({ Parameter: metric.metric, Pass: metric.pass, Warning: metric.warning, Failed: metric.fail, "No Data": metric.unavailable, "Compliance (%)": metric.complianceRate ?? "N/A" }));
      sections.push({ role: "analytics", title: "Metric Health (selected report period)", columns, rows });
    }
    return { id: deviceId, label: getDeviceDisplayName(deviceId), sections };
  }).filter((device) => device.sections.length);
  return { project: state.projectName, devices };
}

async function exportServerReport(format) {
  const report = buildServerReportData();
  if (!report.devices.length) throw new Error("No selected device report data is available.");
  const response = await fetch("/report-render", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ format, report }) });
  if (!response.ok) throw new Error((await response.text()) || `Server returned ${response.status}`);
  const content = await response.blob();
  downloadBlob(content, content.type, `${getExportFileBaseName()}.${format}`);
}

function getExportFileBaseName() {
  const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
  const projectSegment = state.projectName || "project";
  return `${projectSegment}-report-${state.selectedType}-${state.selectedTimeRange}-${timestamp}`;
}

function exportCsv() {
  const datasets = buildRenderedTableDatasets();
  if (!datasets.length) {
    throw new Error("No device data available for CSV export.");
  }

  const dataset = datasets[0];
  const lines = [
    dataset.columns.map((column) => csvEscape(column)).join(","),
    ...dataset.rows.map((row) => dataset.columns.map((column) => csvEscape(row[column])).join(",")),
  ];
  downloadBlob(
    lines.join("\r\n"),
    "text/csv;charset=utf-8;",
    `${getExportFileBaseName()}.csv`
  );
}

async function exportExcel() {
  const exportDatasets = buildAllExportDatasets();
  if (!exportDatasets.length) {
    throw new Error("No device data available for Excel export.");
  }

  if (!window.ExcelJS?.Workbook) {
    throw new Error("Excel library not loaded.");
  }
  await exportExcelWithStyles(exportDatasets);
}

function buildRenderedTableDatasets() {
  const columns = Array.isArray(state.latestReportColumns) ? state.latestReportColumns : [];
  const rows = Array.isArray(state.latestReportRows) ? state.latestReportRows : [];
  if (!columns.length || !rows.length) {
    return [];
  }

  const exportRows = rows.map((row, rowIndex) => {
    const exportRow = {};
    columns.forEach((column) => {
      exportRow[column] = row?.[column] ?? "";
    });
    const rowCellClasses = {
      ...(state.latestCellClasses?.[rowIndex] || {}),
    };
    if (
      columns.includes("Device") &&
      String(rowCellClasses._row || "")
        .split(/\s+/)
        .includes("row-compliant")
    ) {
      rowCellClasses.Device = appendCssClassName(rowCellClasses.Device, "device-compliant");
    }
    if (
      String(rowCellClasses._row || "")
        .split(/\s+/)
        .includes("device-group-alt")
    ) {
      columns.forEach((column) => {
        rowCellClasses[column] = appendCssClassName(
          rowCellClasses[column],
          "device-group-alt"
        );
      });
    }
    exportRow._cellClasses = rowCellClasses;
    return exportRow;
  });

  const reportLabel = state.selectedType === "hist-events"
    ? `${state.projectName || "Report"} - ${state.activeDeviceTab || "Events"}`
    : `${state.projectName || "Report"} - Summary`;

  return [
    {
      deviceId: state.activeDeviceTab || "report",
      label: reportLabel,
      sectionTitle: "",
      hideSectionTitle: true,
      exportRole: "primary-summary",
      columns,
      rows: exportRows,
    },
  ];
}

function buildAllExportDatasets() {
  const primaryDatasets = buildRenderedTableDatasets();
  const supplementalDatasets = buildSupplementalExportDatasets();
  const datasets = [];

  if (primaryDatasets.length) {
    datasets.push(...buildDatasetsWithNonCompliantAppendix(primaryDatasets[0]));
  }

  supplementalDatasets.forEach((dataset) => {
    datasets.push(dataset);
    if (dataset.deviceId === "main-intake-report") {
      const appendix = buildNonCompliantOnlyDataset(dataset);
      if (appendix) datasets.push(appendix);
    }
  });
  return datasets;
}

function buildSupplementalExportDatasets() {
  if (state.selectedType === "hist-events") {
    return [];
  }

  const datasets = [];
  if (Array.isArray(state.latestMainIntakeRows) && state.latestMainIntakeRows.length) {
    datasets.push({
      deviceId: "main-intake-report",
      label: `${state.projectName || "Report"} - Main Intake Mapping`,
      sectionTitle: "",
      hideSectionTitle: true,
      exportRole: "supplemental",
      columns: Array.isArray(state.latestMainIntakeColumns) && state.latestMainIntakeColumns.length
        ? [...state.latestMainIntakeColumns]
        : [...MAIN_INTAKE_REPORT_COLUMNS],
      rows: state.latestMainIntakeRows.map((row) => ({ ...row, _cellClasses: getMainIntakeCellClasses(row) })),
    });
  }

  if (Array.isArray(state.latestPowerQualityRows) && state.latestPowerQualityRows.length) {
    datasets.push({
      deviceId: "power-quality-report",
      label: `${state.projectName || "Report"} - Power Quality Report`,
      sectionTitle: "Power Quality Report",
      exportRole: "supplemental",
      columns: Array.isArray(state.latestPowerQualityColumns) && state.latestPowerQualityColumns.length
        ? [...state.latestPowerQualityColumns]
        : getPowerQualityReportColumns(shouldIncludeDateColumn()),
      rows: state.latestPowerQualityRows.map((row) => ({ ...row })),
    });
  }

  datasets.push(...buildAnalyticsExportDatasets());
  datasets.push(...buildBillingExportDatasets());

  return datasets;
}

function buildAnalyticsExportDatasets() {
  const records = getLatestAnalyticsRecords();
  if (!records.length) return [];
  const summary = buildAnalyticsSummary(records, getLatestAnalyticsEvents(), { scopeKey: "all" });
  const groupColumns = [
    "Type",
    "Group",
    "Devices",
    "Readings",
    "Pass",
    "Warning",
    "Failed",
    "Compliance (%)",
    "PQ Events",
  ];
  const metricColumns = ["Parameter", "Pass", "Warning", "Failed", "No Data", "Compliance (%)"];

  return [
    {
      deviceId: "analytics-groups",
      label: `${state.projectName || "Report"} - Analytics Groups`,
      sectionTitle: "Analytics - Compliance by Electrical Group",
      exportRole: "analytics",
      columns: groupColumns,
      rows: summary.groups.map((group) => ({
        Type: formatAnalyticsGroupType(group.groupType),
        Group: group.groupName,
        Devices: group.deviceCount,
        Readings: group.recordCount,
        Pass: group.compliantCount,
        Warning: group.warningCount,
        Failed: group.failedCount,
        "Compliance (%)": group.complianceRate ?? "N/A",
        "PQ Events": group.eventCount,
      })),
    },
    {
      deviceId: "analytics-metrics",
      label: `${state.projectName || "Report"} - Metric Health`,
      sectionTitle: "Analytics - Metric Health",
      exportRole: "analytics",
      columns: metricColumns,
      rows: summary.metrics.map((metric) => ({
        Parameter: metric.metric,
        Pass: metric.pass,
        Warning: metric.warning,
        Failed: metric.fail,
        "No Data": metric.unavailable,
        "Compliance (%)": metric.complianceRate ?? "N/A",
      })),
    },
  ];
}

function buildBillingExportDatasets() {
  const summary = state.latestBillingSummary;
  if (!summary || !Array.isArray(summary.rows) || !summary.rows.length) return [];
  const currency = summary.tariff?.currency || "MYR";
  const columns = [
    "Group",
    "Meter",
    "Opening kWh",
    "Closing kWh",
    "Import kWh",
    "Peak kWh",
    "Off-peak kWh",
    "Export kWh",
    "Max Demand kW",
    "Average PF",
    "Coverage (%)",
    `Energy Charge (${currency})`,
    `AFA Charge (${currency})`,
    `Demand Charge (${currency})`,
    `Fixed Charge (${currency})`,
    `Tax (${currency})`,
    `Total (${currency})`,
  ];
  return [
    {
      deviceId: "billing-summary",
      label: `${state.projectName || "Report"} - Billing Summary`,
      sectionTitle: "Estimated Billing Summary and Tariff",
      exportRole: "billing",
      columns: [
        "Currency",
        "Rate Mode",
        "Flat Rate / kWh",
        "Peak Rate / kWh",
        "Off-peak Rate / kWh",
        "Peak Window",
        "Peak Days",
        "Export Credit / kWh",
        "Demand Rate / kW",
        "Fixed Charge / Meter",
        "Minimum Charge / Meter",
        "AFA Rate (sen/kWh)",
        "Tax (%)",
        "Rate Source",
        "Meters with Data",
        "Imported kWh",
        "Exported kWh",
        "Peak Demand kW",
        "Coverage (%)",
        "Estimated Total",
      ],
      rows: [
        {
          Currency: currency,
          "Rate Mode": summary.tariff.useTou ? "Time of Use" : "Flat rate",
          "Flat Rate / kWh": summary.tariff.energyRate,
          "Peak Rate / kWh": summary.tariff.peakEnergyRate,
          "Off-peak Rate / kWh": summary.tariff.offPeakEnergyRate,
          "Peak Window": `${summary.tariff.peakStartTime}-${summary.tariff.peakEndTime}`,
          "Peak Days": summary.tariff.peakDays.join(","),
          "Export Credit / kWh": summary.tariff.exportRate,
          "Demand Rate / kW": summary.tariff.demandRate,
          "Fixed Charge / Meter": summary.tariff.fixedCharge,
          "Minimum Charge / Meter": summary.tariff.minimumCharge,
          "AFA Rate (sen/kWh)": summary.tariff.afaRate * 100,
          "Tax (%)": summary.tariff.taxPercent,
          "Rate Source": summary.tariff.sourceLabel,
          "Meters with Data": summary.availableMeterCount,
          "Imported kWh": summary.totalImportedKwh,
          "Exported kWh": summary.totalExportedKwh,
          "Peak Demand kW": summary.peakDemandKw,
          "Coverage (%)": summary.averageCoveragePercent,
          "Estimated Total": Number.isFinite(summary.totalCharge) ? summary.totalCharge : "N/A",
        },
      ],
    },
    {
      deviceId: "billing-analytics",
      label: `${state.projectName || "Report"} - Billing Analytics`,
      sectionTitle: "Estimated Billing Analytics",
      exportRole: "billing",
      columns,
      rows: summary.rows.map((row) => ({
        Group: `${formatAnalyticsGroupType(row.groupType)}: ${row.groupName}`,
        Meter: row.deviceName,
        "Opening kWh": row.openingKwh ?? "N/A",
        "Closing kWh": row.closingKwh ?? "N/A",
        "Import kWh": row.available ? row.importedKwh : "N/A",
        "Peak kWh": row.chargeAvailable && summary.tariff.useTou ? row.peakImportedKwh : "N/A",
        "Off-peak kWh": row.chargeAvailable && summary.tariff.useTou ? row.offPeakImportedKwh : "N/A",
        "Export kWh": row.available ? row.exportedKwh : "N/A",
        "Max Demand kW": row.available ? row.maxDemandKw : "N/A",
        "Average PF": row.averagePowerFactor ?? "N/A",
        "Coverage (%)": row.available ? row.coveragePercent : "N/A",
        [`Energy Charge (${currency})`]: row.chargeAvailable ? row.energyCharge - row.exportCredit : "N/A",
        [`AFA Charge (${currency})`]: row.available ? row.afaCharge : "N/A",
        [`Demand Charge (${currency})`]: row.available ? row.demandCharge : "N/A",
        [`Fixed Charge (${currency})`]: row.available ? row.fixedCharge : "N/A",
        [`Tax (${currency})`]: row.available ? row.taxAmount : "N/A",
        [`Total (${currency})`]: row.chargeAvailable ? row.totalCharge : "N/A",
      })),
    },
  ];
}

function buildDatasetsWithNonCompliantAppendix(primaryDataset) {
  const mainDataset = primaryDataset || null;
  if (!mainDataset) {
    return [];
  }

  const appendixDataset = buildNonCompliantOnlyDataset(mainDataset);
  if (!appendixDataset) {
    return [mainDataset];
  }
  return [mainDataset, appendixDataset];
}

function buildNonCompliantOnlyDataset(primaryDataset) {
  const columns = Array.isArray(primaryDataset?.columns) ? primaryDataset.columns : [];
  const rows = Array.isArray(primaryDataset?.rows) ? primaryDataset.rows : [];
  if (!columns.length || !hasNonCompliantColumns(columns)) {
    return null;
  }

  const filteredRows = rows
    .filter((row) => isNonCompliantRow(row, columns))
    .map((row) => ({
      ...row,
      _cellClasses: row?._cellClasses || {},
    }));

  const nonCompliantRows = filteredRows.length
    ? filteredRows
    : [buildEmptyMessageRow(columns, "No non-compliant rows.")];

  return {
    deviceId: `${primaryDataset.deviceId || "report"}-non-compliant`,
    label: `${primaryDataset.label || "Report"} - Non-Compliant`,
    sectionTitle: "Non-Compliant Readings",
    exportRole: "appendix-non-compliant",
    columns: [...columns],
    rows: nonCompliantRows,
  };
}

function hasNonCompliantColumns(columns) {
  const safeColumns = Array.isArray(columns) ? columns : [];
  return NOMINAL_STATUS_COLUMNS.some((column) => safeColumns.includes(column));
}

function isNonCompliantRow(row, columns) {
  const safeRow = row || {};
  const safeColumns = Array.isArray(columns) ? columns : [];
  const rowCellClasses = safeRow?._cellClasses || {};
  return NOMINAL_STATUS_COLUMNS.some((column) => {
    if (!safeColumns.includes(column)) {
      return false;
    }
    const className = String(rowCellClasses[column] || "").trim();
    return className.split(/\s+/).includes("value-fail");
  });
}

function buildEmptyMessageRow(columns, message) {
  const safeColumns = Array.isArray(columns) ? columns : [];
  const row = {};
  safeColumns.forEach((column, index) => {
    row[column] = index === 0 ? String(message || "") : "";
  });
  row._cellClasses = {};
  return row;
}

function buildExcelDatasetsFromRenderedTable() {
  return buildAllExportDatasets();
}

async function exportExcelWithStyles(datasets) {
  const workbook = new window.ExcelJS.Workbook();
  datasets.forEach((dataset, index) => {
    const fallbackName = `Device ${index + 1}`;
    const worksheet = workbook.addWorksheet(
      toSafeSheetName(dataset.label || dataset.deviceId || fallbackName)
    );

    const columns = Array.isArray(dataset.columns) ? dataset.columns : [];
    const standardRow = getTableStandardRow(columns);
    worksheet.columns = columns.map((column) => ({
      key: column,
      width: Math.max(14, Math.min(60, String(column).length + 6)),
    }));

    let headerRowCount = 1;
    const headerRow = worksheet.addRow(columns);
    styleExcelHeaderRow(headerRow, false);

    if (standardRow) {
      const standardExcelRow = worksheet.addRow(
        columns.map((column) => standardRow?.[column] ?? "")
      );
      styleExcelStandardRow(standardExcelRow);
      headerRowCount = 2;
    }

    dataset.rows.forEach((row) => {
      const rowValues = {};
      columns.forEach((column) => {
        rowValues[column] = row[column] ?? "";
      });
      const excelRow = worksheet.addRow(rowValues);
      const isDeviceGroupStart = String(row?._cellClasses?._row || "")
        .split(/\s+/)
        .includes("device-group-start");
      columns.forEach((column, columnIndex) => {
        const cell = excelRow.getCell(columnIndex + 1);
        applyExcelCellStyle(cell, row?._cellClasses?.[column]);
        if (isDeviceGroupStart) {
          cell.border = {
            ...(cell.border || {}),
            top: { style: "medium", color: { argb: "FF8295A8" } },
            bottom: { style: "thin", color: { argb: "FFE3E8F1" } },
          };
        }
      });
    });

    mergeExcelGroupingCells(worksheet, columns, headerRowCount, dataset.rows);

    worksheet.eachRow((row, rowNumber) => {
      if (rowNumber <= headerRowCount) {
        return;
      }
      row.eachCell((cell) => {
        if (!cell.border) {
          cell.border = {
            bottom: { style: "thin", color: { argb: "FFE3E8F1" } },
          };
        }
      });
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  downloadBlob(
    buffer,
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    `${getExportFileBaseName()}.xlsx`
  );
}

function getGroupedExportColumnName(columns) {
  const safeColumns = Array.isArray(columns) ? columns : [];
  if (safeColumns.includes("Main Intake")) {
    return "Main Intake";
  }
  if (safeColumns.includes("Category")) {
    return "Category";
  }
  if (safeColumns.includes("Substation")) {
    return "Substation";
  }
  return "";
}

function mergeExcelGroupingCells(worksheet, columns, headerRowCount, rows) {
  const safeColumns = Array.isArray(columns) ? columns : [];
  const safeRows = Array.isArray(rows) ? rows : [];
  const groupingColumnName = getGroupedExportColumnName(safeColumns);
  const groupingColumnIndex = safeColumns.indexOf(groupingColumnName);
  if (groupingColumnIndex < 0 || !safeRows.length) {
    return;
  }

  let startIndex = 0;
  while (startIndex < safeRows.length) {
    const currentValue = String(safeRows[startIndex]?.[groupingColumnName] ?? "");
    let span = 1;
    while (
      startIndex + span < safeRows.length &&
      String(safeRows[startIndex + span]?.[groupingColumnName] ?? "") === currentValue
    ) {
      span += 1;
    }

    if (span > 1) {
      const firstRowNumber = headerRowCount + startIndex + 1;
      const lastRowNumber = firstRowNumber + span - 1;
      const excelColumnNumber = groupingColumnIndex + 1;
      worksheet.mergeCells(firstRowNumber, excelColumnNumber, lastRowNumber, excelColumnNumber);
      worksheet.getCell(firstRowNumber, excelColumnNumber).alignment = {
        vertical: "middle",
        horizontal: "left",
      };
    }

    startIndex += span;
  }
}

function styleExcelHeaderRow(row, isToleranceRow = false) {
  row.font = {
    bold: true,
    color: { argb: isToleranceRow ? "FF5B6472" : "FF1F2937" },
  };
  row.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: isToleranceRow ? "FFF3F6FB" : "FFF3F4F6" },
    };
    cell.border = {
      top: { style: "thin", color: { argb: "FFD2D8E3" } },
      left: { style: "thin", color: { argb: "FFD2D8E3" } },
      bottom: { style: "thin", color: { argb: "FFD2D8E3" } },
      right: { style: "thin", color: { argb: "FFD2D8E3" } },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
  });
}

function styleExcelStandardRow(row) {
  row.font = {
    bold: true,
    color: { argb: "FF5B6472" },
  };
  row.eachCell((cell) => {
    cell.fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FFF3F6FB" },
    };
    cell.border = {
      top: { style: "thin", color: { argb: "FFD2D8E3" } },
      left: { style: "thin", color: { argb: "FFD2D8E3" } },
      bottom: { style: "thin", color: { argb: "FFD2D8E3" } },
      right: { style: "thin", color: { argb: "FFD2D8E3" } },
    };
    cell.alignment = { vertical: "middle", horizontal: "left" };
  });
}

function applyExcelCellStyle(cell, cssClassName) {
  const resolvedStyle = getConditionalCellStyle(cssClassName);
  if (!resolvedStyle) {
    return;
  }

  cell.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: resolvedStyle.excelFill },
  };
  cell.font = {
    color: { argb: resolvedStyle.excelFont },
    bold: Boolean(resolvedStyle.bold),
  };
}

function getConditionalCellStyle(cssClassName) {
  const styleMap = {
    "device-compliant": {
      excelFill: "FFDCFCE7",
      excelFont: "FF166534",
      pdfFill: [220, 252, 231],
      pdfText: [22, 101, 52],
      bold: true,
    },
    "value-pass": {
      excelFill: "FFEDFDF3",
      excelFont: "FF166534",
      pdfFill: [237, 253, 243],
      pdfText: [22, 101, 52],
      bold: true,
    },
    "value-warn": {
      excelFill: "FFFFEB66",
      excelFont: "FF1F2937",
      pdfFill: [255, 235, 102],
      pdfText: [31, 41, 55],
      bold: true,
    },
    "value-fail": {
      excelFill: "FFFEF2F2",
      excelFont: "FFB42318",
      pdfFill: [254, 242, 242],
      pdfText: [180, 35, 24],
      bold: true,
    },
    "remark-pass": {
      excelFill: "FFDCFCE7",
      excelFont: "FF166534",
      pdfFill: [220, 252, 231],
      pdfText: [22, 101, 52],
      bold: true,
    },
    "remark-fail": {
      excelFill: "FFFEE2E2",
      excelFont: "FFB42318",
      pdfFill: [254, 226, 226],
      pdfText: [180, 35, 24],
      bold: true,
    },
    "device-group-alt": {
      excelFill: "FFF4F8FA",
      excelFont: "FF1F2937",
      pdfFill: [244, 248, 250],
      pdfText: [31, 41, 55],
      bold: false,
    },
  };

  const classNames = String(cssClassName || "")
    .split(/\s+/)
    .map((className) => className.trim())
    .filter(Boolean);
  for (const className of classNames) {
    if (styleMap[className]) {
      return styleMap[className];
    }
  }
  return null;
}

function appendCssClassName(existingClassName, nextClassName) {
  const classNames = new Set(
    String(existingClassName || "")
      .split(/\s+/)
      .map((className) => className.trim())
      .filter(Boolean)
  );
  if (String(nextClassName || "").trim()) {
    classNames.add(String(nextClassName).trim());
  }
  return Array.from(classNames).join(" ");
}

function buildExportDatasetsByDevice() {
  const deviceTables = Array.isArray(state.latestDeviceTables) ? state.latestDeviceTables : [];
  if (!deviceTables.length) {
    return [];
  }

  const includeDate = shouldIncludeDateColumn();

  if (state.selectedType === "hist-events") {
    return deviceTables.map((deviceTable) => ({
      deviceId: deviceTable.deviceId,
      label: deviceTable.label,
      columns: includeDate ? ["Date", "Time", "Event"] : ["Time", "Event"],
      rows: buildEventExportRows(deviceTable.rows || []),
    }));
  }

  return deviceTables.map((deviceTable) => ({
    deviceId: deviceTable.deviceId,
    label: deviceTable.label,
    columns: getNominalReportColumns(includeDate),
    rows: buildNominalExportRows(deviceTable.rows || [], deviceTable, includeDate),
  }));
}

function buildEventExportRows(rows) {
  const safeRows = Array.isArray(rows) ? rows : [];
  const exportRows = [];
  let previousDateKey = "";

  safeRows.forEach((row) => {
    const capturedAt = row?._capturedAt || row?.Date || "";
    const currentDateKey = getDateKey(capturedAt);
    if (previousDateKey && currentDateKey !== previousDateKey) {
      exportRows.push({
        Date: "",
        Time: "",
        Event: "",
      });
    }

    exportRows.push({
      Date: currentDateKey,
      Time: getTimeKey(capturedAt || row?.Time || ""),
      Event: row?.Event ?? "",
    });
    previousDateKey = currentDateKey;
  });

  return exportRows;
}

function buildNominalExportRows(rows, deviceTable = null, includeDate = true) {
  const safeRows = Array.isArray(rows) ? rows : [];
  if (!safeRows.length) {
    return [];
  }

  const byDate = new Map();
  safeRows.forEach((row) => {
    const dateKey = getDateKey(row?._capturedAt || row?.Date || "");
    if (!byDate.has(dateKey)) {
      byDate.set(dateKey, []);
    }
    byDate.get(dateKey).push(row);
  });

  const sortedDates = Array.from(byDate.keys()).sort((left, right) =>
    String(left).localeCompare(String(right))
  );
  const exportRows = [];
  const deviceId = deviceTable?.deviceId || "";
  const deviceLabel = deviceTable?.label || deviceTable?.deviceId || "";
  const substationLabel = deviceTable?.substation || getDeviceSubstation(deviceId);

  sortedDates.forEach((dateKey) => {
    const complianceRow = buildNominalDeviceComplianceRow(
      deviceId,
      deviceLabel,
      substationLabel,
      byDate.get(dateKey) || [],
      state.latestDatasetColumns,
      new Map([[deviceId, byDate.get(dateKey) || []]])
    );
    if (!complianceRow) {
      return;
    }

    const exportRow = {
      Substation: complianceRow.row?.Substation ?? substationLabel,
      Device: complianceRow.row?.Device ?? deviceLabel,
      "LV Voltage": complianceRow.row?.["LV Voltage"] ?? "",
      "HV Voltage": complianceRow.row?.["HV Voltage"] ?? "",
      Load: complianceRow.row?.Load ?? "",
      "LV Power Factor": complianceRow.row?.["LV Power Factor"] ?? "",
      "LV Voltage Unbalance": complianceRow.row?.["LV Voltage Unbalance"] ?? "",
      "LV Current Unbalance": complianceRow.row?.["LV Current Unbalance"] ?? "",
      "TX Temperature": complianceRow.row?.["TX Temperature"] ?? "",
      "TX Pressure": complianceRow.row?.["TX Pressure"] ?? "",
      _cellClasses: complianceRow.cellClasses || {},
    };
    if (includeDate) {
      exportRow.Date = dateKey;
    }
    exportRows.push(exportRow);
  });

  return exportRows;
}

function toSafeSheetName(value) {
  const text = String(value ?? "Sheet").replace(/[\\/*?:[\]]/g, " ").trim();
  if (!text) {
    return "Sheet";
  }
  return text.slice(0, 31);
}

function toSafeFileSegment(value) {
  const text = String(value ?? "device").replace(/[<>:\"/\\|?*\x00-\x1F]/g, " ").trim();
  if (!text) {
    return "device";
  }
  return text.replace(/\s+/g, "-");
}

function exportPdf() {
  if (!window.jspdf || !window.jspdf.jsPDF) {
    throw new Error("PDF library not loaded.");
  }

  const exportDatasets = buildAllExportDatasets();
  if (!exportDatasets.length) {
    throw new Error("No device data available for PDF export.");
  }

  if (typeof window.jspdf.jsPDF.API?.autoTable !== "function") {
    throw new Error("PDF table plugin not loaded.");
  }

  const doc = new window.jspdf.jsPDF({ orientation: "portrait", unit: "pt", format: "a4" });
  const appendixDatasets = exportDatasets.filter(
    (dataset) => String(dataset?.exportRole || "") === "appendix-non-compliant"
  );
  const mainDatasets = exportDatasets.filter(
    (dataset) => String(dataset?.exportRole || "") !== "appendix-non-compliant"
  );

  let currentY = renderPdfDocumentHeader(doc, "");
  mainDatasets.forEach((dataset, index) => {
    const sectionResult = renderPdfDatasetSection(doc, dataset, currentY, {
      renderLegend: String(dataset?.exportRole || "") === "primary-summary",
      forcePageBreak: false,
      isFirstSection: index === 0,
    });
    currentY = sectionResult.nextY;
  });

  appendixDatasets.forEach((dataset, index) => {
    doc.addPage("a4", "portrait");
    const headerNote = index === 0 ? "Non-Compliant Appendix" : "";
    const sectionStartY = renderPdfDocumentHeader(doc, headerNote);
    const sectionResult = renderPdfDatasetSection(doc, dataset, sectionStartY, {
      renderLegend: false,
      forcePageBreak: false,
      isFirstSection: true,
    });
    currentY = sectionResult.nextY;
  });

  doc.save(`${getExportFileBaseName()}.pdf`);
}

function renderPdfDocumentHeader(doc, noteText = "") {
  doc.setFontSize(10);
  doc.text("Electrical System Daily Power Quality and Performance Report", 18, 18);
  doc.setFontSize(8);
  doc.text(`Project: ${state.projectName || "Report"} | Range: ${state.selectedTimeRange}`, 18, 30);
  if (String(noteText || "").trim()) {
    doc.text(String(noteText).trim(), 18, 41);
    return 53;
  }
  return 42;
}

function ensurePdfPageSpace(doc, startY, requiredHeight = 60) {
  const pageHeight = doc.internal.pageSize.getHeight();
  if (startY <= pageHeight - requiredHeight) {
    return startY;
  }
  doc.addPage("a4", "portrait");
  return renderPdfDocumentHeader(doc, "");
}

function renderPdfDatasetSection(doc, dataset, startY, options = {}) {
  const safeDataset = dataset || {};
  const columns = Array.isArray(safeDataset.columns) ? safeDataset.columns : [];
  const rows = buildPdfDatasetRowsWithStandardRow(safeDataset);
  const sectionTitle = getPdfDatasetSectionTitle(safeDataset);
  const headerRows = [columns];
  const safeOptions = options && typeof options === "object" ? options : {};

  let currentY = startY;
  if (!safeOptions.isFirstSection) {
    currentY += 6;
  }
  currentY = ensurePdfPageSpace(doc, currentY, 70);

  const showSectionTitle = !Boolean(safeDataset?.hideSectionTitle) && String(sectionTitle || "").trim();
  if (showSectionTitle) {
    doc.setFontSize(8.5);
    doc.text(sectionTitle, 18, currentY);
  }

  doc.autoTable({
    head: headerRows,
    body: buildPdfDatasetBodyRows(columns, rows),
    startY: currentY + (showSectionTitle ? 6 : 0),
    margin: { top: 18, right: 18, bottom: 14, left: 18 },
    tableWidth: "auto",
    styles: {
      fontSize: 6,
      cellPadding: { top: 1, right: 1.6, bottom: 1, left: 1.6 },
      lineColor: [226, 232, 240],
      lineWidth: 0.25,
      overflow: "linebreak",
      cellWidth: "auto",
      minCellHeight: 9.8,
    },
    headStyles: {
      fillColor: [15, 118, 110],
      textColor: [255, 255, 255],
      fontSize: 6.2,
      cellPadding: { top: 1.2, right: 1.6, bottom: 1.2, left: 1.6 },
    },
    columnStyles: getPdfColumnStyles(columns),
    didParseCell: (hookData) => {
      if (hookData.section !== "body") {
        return;
      }

      const rowData = rows[hookData.row.index] || {};
      if (rowData?._isStandardRow) {
        hookData.cell.styles.fillColor = [243, 246, 251];
        hookData.cell.styles.textColor = [91, 100, 114];
        hookData.cell.styles.fontStyle = "bold";
        return;
      }

      if (
        String(rowData?._cellClasses?._row || "")
          .split(/\s+/)
          .includes("device-group-start")
      ) {
        hookData.cell.styles.lineColor = [130, 149, 168];
        hookData.cell.styles.lineWidth = {
          top: 0.8,
          right: 0.25,
          bottom: 0.25,
          left: 0.25,
        };
      }

      const columnName = columns[hookData.column.index];
      const cssClassName = rowData?._cellClasses?.[columnName];
      const resolvedStyle = getConditionalCellStyle(cssClassName);
      if (!resolvedStyle) {
        return;
      }

      hookData.cell.styles.fillColor = resolvedStyle.pdfFill;
      hookData.cell.styles.textColor = resolvedStyle.pdfText;
      if (resolvedStyle.bold) {
        hookData.cell.styles.fontStyle = "bold";
      }
    },
  });

  currentY = (doc.lastAutoTable?.finalY || currentY + 6) + 12;
  return {
    nextY: currentY,
  };
}

function getPdfDatasetSectionTitle(dataset) {
  const explicitTitle = String(dataset?.sectionTitle || "").trim();
  if (explicitTitle) {
    return explicitTitle;
  }
  return String(dataset?.label || dataset?.deviceId || "Report").trim() || "Report";
}

function buildPdfDatasetRowsWithStandardRow(dataset) {
  const columns = Array.isArray(dataset?.columns) ? dataset.columns : [];
  const rows = Array.isArray(dataset?.rows) ? dataset.rows : [];
  const standardRow = getTableStandardRow(columns);
  return standardRow ? [standardRow, ...rows] : rows;
}

function buildPdfDatasetBodyRows(columns, rows) {
  const groupedColumnName = getGroupedExportColumnName(columns);
  let previousGroupedValue = null;

  return rows.map((row) =>
    columns.map((column) => {
      const rawValue = row?.[column];
      const textValue = rawValue === null || rawValue === undefined ? "" : String(rawValue);
      if (!groupedColumnName || column !== groupedColumnName) {
        return textValue;
      }
      if (textValue && textValue === previousGroupedValue) {
        return "";
      }
      previousGroupedValue = textValue;
      return textValue;
    })
  );
}

function getPdfColumnStyles(columns) {
  const safeColumns = Array.isArray(columns) ? columns : [];
  const styles = {};

  if (safeColumns.includes("LV Power Factor")) {
    safeColumns.forEach((_column, index) => {
      styles[index] = {
        cellWidth: "auto",
        overflow: "linebreak",
      };
    });
    return styles;
  }

  if (safeColumns.includes("Event")) {
    const widthByColumn = {
      Date: 60,
      Time: 54,
      Event: "auto",
    };
    safeColumns.forEach((column, index) => {
      styles[index] = {
        cellWidth: widthByColumn[column] || "auto",
        overflow: "linebreak",
      };
    });
    return styles;
  }

  if (safeColumns.includes("Event Type")) {
    const widthByColumn = {
      Category: 58,
      Device: 76,
      Date: 56,
      "Start Time": 54,
      "Duration (ms)": 48,
      "Min. Voltage": 54,
      "Max. Voltage": 54,
      "Event Type": 78,
      Phase: 42,
      "Event Voltage (Deviation)": 50,
    };
    safeColumns.forEach((column, index) => {
      styles[index] = {
        cellWidth: widthByColumn[column] || "auto",
        overflow: "linebreak",
      };
    });
    return styles;
  }

  safeColumns.forEach((_column, index) => {
    styles[index] = {
      cellWidth: "auto",
      overflow: "linebreak",
    };
  });
  return styles;
}

function csvEscape(value) {
  const text = value === null || value === undefined ? "" : String(value);
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, "\"\"")}"`;
  }
  return text;
}

function downloadBlob(content, mimeType, filename) {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  URL.revokeObjectURL(url);
}

function setStatus(message, isError = false) {
  statusMessage.textContent = message;
  statusMessage.classList.toggle("error", isError);
}

function beginReportProgress() {
  if (state.reportProgressHideTimer) {
    clearTimeout(state.reportProgressHideTimer);
    state.reportProgressHideTimer = null;
  }
  reportProgress.classList.remove("hidden", "complete", "error");
  updateReportProgress(1, "Preparing report", "Creating API request plan");
}

function createReportFetchProgressHandler({ start, end, label, discoveryExpected }) {
  const safeStart = Math.max(0, Math.min(100, Number(start) || 0));
  const safeEnd = Math.max(safeStart, Math.min(100, Number(end) || safeStart));
  const span = safeEnd - safeStart;
  return ({ phase, completed, total }) => {
    const safeTotal = Math.max(1, Number(total) || 1);
    const ratio = Math.max(0, Math.min(1, (Number(completed) || 0) / safeTotal));
    let stageRatio = ratio;
    let detailLabel = label;
    if (discoveryExpected && phase === "descriptions") {
      stageRatio = ratio * 0.16;
      detailLabel = "Discovering available meter values";
    } else if (discoveryExpected && phase === "data") {
      stageRatio = 0.16 + ratio * 0.84;
    }
    updateReportProgress(
      safeStart + span * stageRatio,
      detailLabel,
      `${Math.min(Number(completed) || 0, safeTotal)} of ${safeTotal} request(s) completed`
    );
  };
}

function updateReportProgress(percent, label, detail = "") {
  const safePercent = Math.max(0, Math.min(100, Math.round(Number(percent) || 0)));
  reportProgress.classList.remove("hidden");
  reportProgressLabel.textContent = label || "Generating report";
  reportProgressValue.textContent = `${safePercent}%`;
  reportProgressDetail.textContent = detail;
  reportProgressFill.style.width = `${safePercent}%`;
  reportProgressBar.setAttribute("aria-valuenow", String(safePercent));
}

function completeReportProgress(detail = "") {
  reportProgress.classList.remove("error");
  reportProgress.classList.add("complete");
  updateReportProgress(100, "Report ready", detail);
  scheduleReportProgressHide(1400);
}

function failReportProgress(label) {
  reportProgress.classList.remove("complete");
  reportProgress.classList.add("error");
  reportProgressLabel.textContent = label || "Report generation stopped";
  reportProgressDetail.textContent = "See the status message for details.";
  scheduleReportProgressHide(2600);
}

function scheduleReportProgressHide(delayMs) {
  if (state.reportProgressHideTimer) clearTimeout(state.reportProgressHideTimer);
  state.reportProgressHideTimer = setTimeout(() => {
    reportProgress.classList.add("hidden");
    state.reportProgressHideTimer = null;
  }, delayMs);
}

function setReportLoadingState(isLoading) {
  generateReportButton.disabled = Boolean(isLoading);
  generateReportButton.textContent = isLoading ? "Generating..." : "Generate Report";
  if (isLoading) {
    exportReportButton.disabled = true;
  } else {
    updateExportAvailability();
  }
}
