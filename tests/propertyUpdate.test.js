const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const Property = require('../src/models/Property.model');
const { Policy } = require('../src/models/Policy.model');
const { updateProperty } = require('../src/controllers/propertyController');

const createMockRes = () => {
  const res = {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
};

describe('propertyController updateProperty active-policy lock', () => {
  const originalPropertyFindOne = Property.findOne;
  const originalPolicyFindOne = Policy.findOne;

  afterEach(() => {
    Property.findOne = originalPropertyFindOne;
    Policy.findOne = originalPolicyFindOne;
  });

  it('blocks coverageTier change with 409 when property has an Active paid policy', async () => {
    Property.findOne = async () => ({
      _id: '507f1f77bcf86cd799439011',
      hostId: '507f1f77bcf86cd799439012',
      title: 'Nandu PG',
      propertyType: 'House',
      hasPoolOrJacuzzi: false,
      estimatedContentsValue: 10000,
      coverageTier: 'Standard',
      status: 'Active_Monitoring',
      calendarFeeds: [{ _id: 'f1' }],
      address: { streetAddress: 'A', city: 'Pune', state: 'MH', postalCode: '411001', country: 'IN' },
    });
    Policy.findOne = () => ({
      select: async () => ({ _id: 'pol-active', coverageTier: 'Standard' }),
    });

    const req = {
      params: { id: '507f1f77bcf86cd799439011' },
      user: { _id: '507f1f77bcf86cd799439012' },
      body: { coverageTier: 'Premier' },
    };
    const res = createMockRes();

    await updateProperty(req, res);

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.success, false);
    assert.match(res.body.message, /Active paid policy/i);
  });
});
